import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { originalPage, replacePage } from './repair-page.js'
import { untranslatedLocations } from './translation-coverage.js'
import { checkPdf } from './pdf.js'
import { translate, translationAccount } from './translate.js'

import { maxChunkLength, maxContextLength, translateSelection } from './word-translation.js'

const digest = data => createHash('sha256').update(data).digest('hex')
const route = '/api/pdfKit.translation'

// The preview owns these tasks. They survive closing a tab and never enter the agent inbox.
export function mountPreviewTranslation(ctx, run = translate) {
  const tasks = new Map()
  const legacyChecks = new Map()
  const lifetime = new AbortController()
  const root = join(process.env.TRANSO_HOME || join(homedir(), '.transo'), 'storages', 'transo-pdf-kit')
  const snapshot = task => ({ state: task.state, id: task.id, progress: task.progress, phase: task.phase, error: task.error, page: task.page })

  async function produce(task, scope, source, folder, pairName, cached) {
    const signal = task.controller.signal
    let stage
    try {
      const account = await translationAccount(ctx, ctx.agents.get(scope.sessionId))
      const input = await ctx.workspaceFiles.readBytes(scope, source.absolutePath, {}, signal)
      if (input.version !== source.version) throw Error('原文已更新，请重新翻译。')
      checkPdf(input.data)
      const options = { ...account, targetLang: 'zh', mode: 'mono', signal,
        progress: (line, phase) => { task.progress = line; task.phase = phase } }
      let mono, issues
      if (task.page) {
        const single = await originalPage(input.data, task.page)
        const result = await run(single, { ...options, fresh: true })
        signal.throwIfAborted()
        if ((await untranslatedLocations(single, result.mono)).length) throw Error('本页仍有英文段落，可再次重译。')
        const previous = await readFile(join(folder, cached.hashes[1] + '.pdf'))
        mono = await replacePage(previous, task.page, result.mono)
        issues = cached.issues.filter(issue => issue.page !== task.page)
      } else {
        const result = await run(input.data, options)
        mono = result.mono
        signal.throwIfAborted()
        const [original, translated] = await Promise.all([input.data, mono].map(data => PDFDocument.load(data)))
        if (original.getPageCount() !== translated.getPageCount()) throw Error('译文与原文页数不一致，无法逐页对照。')
        issues = await untranslatedLocations(input.data, mono)
      }
      signal.throwIfAborted()
      await mkdir(folder, { recursive: true, mode: 0o700 })
      stage = await mkdtemp(join(folder, '.building-'))
      const translatedHash = digest(mono)
      const output = join(folder, translatedHash + '.pdf')
      await writeFile(join(stage, 'translation.pdf'), mono, { mode: 0o600 })
      const manifest = { version: 1, coverageVersion: 2, issues, original: source.absolutePath,
        translation: ctx.fs.processPathFromHostPath(output),
        page: issues[0]?.page ?? 1, boxes: [], hashes: [digest(input.data), translatedHash] }
      await writeFile(join(stage, pairName), JSON.stringify(manifest), { mode: 0o600 })
      // The preview has its own file-size and access policy. A successful
      // translator exit alone does not mean the reader can open the output.
      const stagedPdf = join(stage, 'translation.pdf')
      await ctx.workspaceFiles.readBytes(scope, ctx.fs.processPathFromHostPath(stagedPdf), {}, signal)
      const current = await ctx.workspaceFiles.stat(scope, source.absolutePath, signal)
      if (current.version !== source.version) throw Error('原文已更新，请重新翻译。')
      signal.throwIfAborted()
      await rename(stagedPdf, output)
      signal.throwIfAborted()
      // Publish the manifest last. Readers always see a complete pair.
      await rename(join(stage, pairName), join(folder, pairName))
      task.state = 'complete'
    } catch (error) {
      task.state = signal.aborted ? 'idle' : 'failed'
      if (!signal.aborted) task.error = error.message
    } finally {
      if (stage) await rm(stage, { recursive: true, force: true })
    }
  }

  async function handle(request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw Error('Expected JSON')
    const { op, sessionId, path, id, page, translationHash, text, context } = await request.json()
    if (!['inspect','start','cancel','repair','lookup'].includes(op) || typeof sessionId !== 'string' ||
        typeof path !== 'string' || !/\.pdf$/i.test(path)) throw Error('Invalid PDF request')
    const signal = AbortSignal.any([request.signal, lifetime.signal])
    const scope = await ctx.typert.lookups.get('workspaceFileScope')?.resolve(sessionId)
    if (!scope) throw Error('请在文件所属的会话中打开原文。')
    const source = await ctx.workspaceFiles.stat(scope, path, signal)
    if (op === 'lookup') {
      if (typeof text !== 'string' || !text.trim() || text.length > maxChunkLength || typeof context !== 'string' || context.length > maxContextLength) throw Error('Invalid PDF selection')
      const account = await translationAccount(ctx, ctx.agents.get(scope.sessionId))
      return translateSelection(account, text.trim(), context, signal)
    }
    const key = digest(JSON.stringify([sessionId, source.absolutePath, source.version, 'zh', 1]))
    const folder = join(root, key)
    const pairName = basename(source.absolutePath).slice(0, 42).replace(/\.pdf$/i, '') + '.pdfpair'
    const pair = ctx.fs.processPathFromHostPath(join(folder, pairName))
    if (!pair) throw Error('当前文件系统无法打开本机生成的双语译文。')
    let task = tasks.get(key)
    function activeJob(current) {
      if (op === 'repair' && current.page !== page) throw Error('另一个翻译任务正在运行，完成后可重译本页。')
      return snapshot(current)
    }
    if (task?.state === 'running') {
      if (op === 'cancel' && task.id === id) task.controller.abort()
      return activeJob(task)
    }
    let cachedResult
    try {
      const cached = JSON.parse(await readFile(join(folder, pairName), 'utf8'))
      if (cached.original === source.absolutePath && /^[a-f0-9]{64}$/.test(cached.hashes?.[1])) {
        const pdf = join(folder, cached.hashes[1] + '.pdf')
        await access(pdf)
        let issues = cached.coverageVersion === 2 ? cached.issues : cached.coverageVersion === 1 ? [] : legacyChecks.get(pdf)
        if (!issues) {
          const input = await ctx.workspaceFiles.readBytes(scope, source.absolutePath, {}, signal)
          if (input.version !== source.version) throw Error('原文已更新，请重新打开。')
          issues = await untranslatedLocations(input.data, await readFile(pdf))
          if (legacyChecks.size >= 32) legacyChecks.delete(legacyChecks.keys().next().value)
          legacyChecks.set(pdf, issues)
        }
        cachedResult = { state: issues.length ? 'partial' : 'complete', pair, issues, hashes: cached.hashes,
          translation: ctx.fs.processPathFromHostPath(pdf) }
      }
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
    // Recheck after disk I/O so simultaneous tabs share one translator.
    task = tasks.get(key)
    if (task?.state === 'running') return activeJob(task)
    if (cachedResult) {
      if (op !== 'repair' || translationHash !== cachedResult.hashes[1]) {
        if (task?.page && task.error) return { ...cachedResult, error: task.error, errorPage: task.page }
        return cachedResult
      }
      if (!cachedResult.issues.some(issue => issue.page === page)) return cachedResult
    } else if (op === 'repair') throw Error('原文或译文已更新，请重新打开双语对照。')
    else if (op !== 'start') return task ? snapshot(task) : { state: 'idle' }
    signal.throwIfAborted()
    task = { state: 'running', id: randomUUID(), page: op === 'repair' ? page : undefined, controller: new AbortController() }
    tasks.set(key, task)
    task.done = produce(task, scope, source, folder, pairName, cachedResult).finally(() => {
      if (task.state !== 'failed' && tasks.get(key) === task) tasks.delete(key)
    })
    return snapshot(task)
  }

  ctx.connection.fetch.register({ path: route, methods: ['POST'], requestBody: 'buffered', async fetch(request) {
    try { return Response.json(await handle(request), { headers: { 'cache-control': 'no-store' } }) }
    catch (error) { return Response.json({ error: error.message }, { status: 400 }) }
  } })
  ctx.effect(() => async () => {
    lifetime.abort()
    for (const task of tasks.values()) task.controller.abort()
    await Promise.allSettled([...tasks.values()].map(task => task.done))
    tasks.clear()
  })
}
