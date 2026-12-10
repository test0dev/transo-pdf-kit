import { createHash } from 'node:crypto'
import { basename, extname, join } from 'node:path'
import { homedir } from 'node:os'
import { mkdtemp, mkdir, writeFile, readFile, rm, link } from 'node:fs/promises'

// Render from a private snapshot. A PDF opened in the reader keeps its own immutable path.
export function mountWordPreview(ctx) {
  const lifetime = new AbortController()
  const root = join(process.env.TRANSO_HOME || join(homedir(), '.transo'), 'storages', 'transo-pdf-kit', 'word')
  let engine
  const active = new Set()
  // Keep explicit font repairs ahead of the Host's old content-only cache for this version.
  const repairs = new Map()
  async function render(request, signal) {
    const { sessionId, path, refresh = false } = await request.json()
    if (typeof refresh !== 'boolean' || typeof sessionId !== 'string' || typeof path !== 'string' || !/\.docx?$/i.test(path)) throw Error('请选择 Word 文档。')
    const scope = await ctx.typert.lookups.get('workspaceFileScope')?.resolve(sessionId)
    if (!scope) throw Error('请在文件所属的会话中打开文档。')
    const hostKit = ctx.get('officeKit')
    const fromHost = hostKit && !refresh
    const input = fromHost ? await hostKit.render(scope, path, 'foreground', signal)
      : await ctx.workspaceFiles.readBytes(scope, path, {}, signal)
    const revision = JSON.stringify([sessionId, input.absolutePath, input.version, hostKit?.generation])
    if (fromHost && repairs.has(revision)) return repairs.get(revision)
    if (!input.eof) throw Error('未能读取完整的 Word 文档。')
    await mkdir(root, { recursive: true, mode: 0o700 })
    const temp = await mkdtemp(join(root, '.render-'))
    try {
      const output = join(temp, 'preview.pdf')
      let missingFonts = input.missingFonts
      if (fromHost) {
        await writeFile(output, input.data, { mode: 0o600, signal })
      } else {
        // The host cache keys on document content. Explicit font repair needs a new render of unchanged bytes.
        const source = join(temp, 'input' + extname(path).toLowerCase())
        await writeFile(source, input.data, { mode: 0o600, signal })
        engine ??= import('@deepseek-ai/libreoffice-kit').then(kit => kit.createConverter({ maxImageResolution: 192 }))
          .catch(error => { engine = undefined; throw error })
        const converter = await engine
        const result = await converter.render({ inputPath: source, outputPath: output }, signal)
        missingFonts = result.missingFonts
      }
      const current = await ctx.workspaceFiles.stat(scope, path, signal)
      if (current.version !== input.version || current.absolutePath !== input.absolutePath) throw Error('原文已变更，请重新转换。')
      const pdf = fromHost ? input.data : await readFile(output, { signal })
      const hash = createHash('sha256').update(sessionId).update('\0').update(pdf).digest('hex')
      const folder = join(root, hash)
      const name = basename(input.absolutePath.replaceAll('\\', '/')).replace(/\.docx?$/i, '.pdf')
      const destination = join(folder, name)
      const pdfPath = ctx.fs.processPathFromHostPath(destination)
      if (!pdfPath) throw Error('当前会话无法打开转换后的本机 PDF。')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      // A concurrent conversion may already have published these identical bytes.
      try { await link(output, destination) } catch (error) { if (error.code !== 'EEXIST') throw error }
      const snapshot = { path: pdfPath, name, version: input.version, missingFonts }
      if (refresh && hostKit) {
        if (repairs.size >= 128) repairs.delete(repairs.keys().next().value)
        repairs.set(revision, snapshot)
      }
      return snapshot
    } finally { await rm(temp, { recursive: true, force: true }) }
  }
  ctx.connection.fetch.register({ path: '/api/pdfKit.wordPreview', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 })
      if (active.size >= 4) return Response.json({ error: 'Word 转换任务较多，请稍后重试。' }, { status: 429 })
      const operation = render(request, AbortSignal.any([request.signal, lifetime.signal]))
      active.add(operation)
      try { return Response.json(await operation, { headers: { 'cache-control': 'no-store' } }) }
      catch (error) { return Response.json({ error: error.message }, { status: 400 }) }
      finally { active.delete(operation) }
    } })
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(active)
    await (await engine)?.dispose()
  })
}
