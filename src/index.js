import { mountWordPreview } from './word-preview.js'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { managedPython } from './runtime.js'
import { buildPdf } from './build.js'
import { checkPdf, createExtractor, inspect, screenshots } from './pdf.js'
import { translate, translationAccount } from './translate.js'
import { mountPreviewTranslation } from './preview-translation.js'

export const name = 'transo-pdf-kit'
export const inject = ['skills', 'tools', 'fs', 'workingDirectory', 'agents']
const assetRoot = fileURLToPath(new URL('../assets/pdf/', import.meta.url))
const description = 'Parse and cite PDF pages, build and visually review PDF reports, translate papers and open a bilingual reader.'
const requiredPath = { type: 'string', description: 'Workspace file path' }
const pages = { type: 'array', items: { type: 'integer' } }
const textOutput = { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export function apply(ctx) {
  ctx.inject(['connection', 'workspaceFiles', 'typert', 'fs'], mountWordPreview)
  ctx.inject(['connection', 'workspaceFiles', 'typert', 'agents', 'fs'], scope => { mountPreviewTranslation(scope) })
  const extract = createExtractor()
  const marked = new WeakSet()
  const names = new Set()
  const candidate = { name: 'pdf', description, provider: name, source: 'bundled', rank: 600,
    invocation: { modelInvocable: true, userInvocable: true }, resourceBase: { kind: 'directory', path: assetRoot },
    locator: join(assetRoot, 'SKILL.md') }
  ctx.skills.registerProvider(() => ({
    name, async list() { return { candidates: [candidate], complete: true } },
    async get({ locator, rank, ...summary }) {
      if (summary.name !== 'pdf') return
      return { ...summary, content: (await readFile(candidate.locator, 'utf8')).replace(/^---[\s\S]*?---\s*/, '') }
    },
  }))
  ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'skill' && exec.arguments?.name === 'pdf' && exec.agent && !result.isError) marked.add(exec.agent)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'user/message' && event.data.source.kind === 'skill-invocation' && event.data.source.name === 'pdf') {
      const agent = ctx.agents.get(session.id)
      if (agent?.session === session) marked.add(agent)
    }
  })
  const when = ({ agent }) => marked.has(agent) || !!agent?.session?.requestHeader()?.tools?.some(t => names.has(t.name))
  function tool(name, description, properties, required, execute, output = textOutput) {
    names.add(name)
    ctx.tools.register({ name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
      execute, output }, { when })
  }
  async function resolveFile(path, { agent, signal }) {
    if (!agent) throw Error('PDF tools require an active agent')
    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    return ctx.fs.resolve(path, { cwd, signal })
  }
  async function read(path, exec, max = 64 * 1024 ** 2) {
    return ctx.fs.readBytes(await resolveFile(path, exec), exec.signal, max)
  }
  const directories = new Map()
  const disposed = new WeakSet()
  async function save(agent, filename, bytes) {
    const folder = await mkdtemp(join(tmpdir(), 'transo-pdf-'))
    try {
      const file = join(folder, filename)
      const path = ctx.fs.processPathFromHostPath(file)
      if (!path) throw Error('PDF outputs require a host-mapped workspace')
      await writeFile(file, bytes, { mode: 0o600 })
      if (disposed.has(agent)) throw Error('The session has ended')
      const owned = directories.get(agent) ?? []
      owned.push(folder)
      directories.set(agent, owned)
      return path
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  }
  // Keep the tool result synchronous for its caller, but show first-use downloads
  // in the session's task list. A cached runtime needs no background task.
  async function withPreparation(exec, label, operation) {
    const cancel = new AbortController()
    const signal = AbortSignal.any([exec.signal, cancel.signal])
    const outcome = Promise.withResolvers()
    let job, registrationAttempted = false
    function progress(line, phase) {
      if (signal.aborted) return
      if (!registrationAttempted && (phase === 'downloadRuntime' || phase === 'installRuntime')) {
        registrationAttempted = true
        try {
          ctx.get?.('jobs')?.start({ kind: 'pdf-setup', owner: exec.agent.session.id, label,
            run(handle) {
              job = handle
              return { cancel: () => cancel.abort(), done: outcome.promise }
            } })
        } catch (error) {
          ctx.logger?.warn('Unable to show PDF component preparation in the task list', error.message)
        }
      }
      job?.updateProgress(line)
    }
    try {
      const result = await operation(signal, progress)
      outcome.resolve({ status: 'completed' })
      return result
    } catch (error) {
      outcome.resolve({ status: signal.aborted ? 'killed' : 'failed', detail: error.message })
      throw error
    }
  }
  async function release(agent) {
    disposed.add(agent)
    const owned = directories.get(agent) ?? []
    directories.delete(agent)
    await Promise.all(owned.map(dir => rm(dir, { recursive: true, force: true })))
  }
  ctx.on('agent/disposed', ({ agent }) => release(agent))
  ctx.effect(() => () => Promise.all([...directories.keys()].map(release)))

  tool('pdf_info', 'Read metadata, outline titles and first-page complexity.', { path: requiredPath }, ['path'],
    async (a, e) => inspect(await read(a.path, e)))
  tool('pdf_extract', 'Read up to eight numbered pages, optionally matching text. Coordinates are in page points from top left.',
    { path: requiredPath, pages, query: { type: 'string' }, ocr: { type: 'boolean' },
      format: { type: 'string', enum: ['json', 'markdown'] } }, ['path'],
    async (a, e) => ({ pages: await extract(await read(a.path, e), a) }))
  tool('pdf_script_runtime', 'Prepare the Python interpreter for the bundled PDF scripts and return its path.', {}, [],
    async (_, e) => {
      const interpreter = await withPreparation(e, '准备 PDF 脚本组件', (signal, progress) => managedPython('scripts', signal, progress))
      const python = ctx.fs.processPathFromHostPath(interpreter)
      if (!python) throw Error('PDF scripts require a host-mapped workspace')
      return { python }
    })
  tool('pdf_build', 'Print self-contained HTML to a temporary PDF. Inspect warnings and rendered pages before delivery.',
    { sourcePath: requiredPath }, ['sourcePath'], async (a, e) => {
      const source = await read(a.sourcePath, e, 8 * 1024 ** 2)
      const html = new TextDecoder('utf-8', { fatal: true }).decode(source)
      const { pdf, ...report } = await withPreparation(e, '准备 PDF 打印组件', (signal, progress) => buildPdf(html, signal, progress))
      return { file: await save(e.agent, 'report.pdf', pdf), ...report }
    })
  tool('pdf_render_pages', 'Inspect up to four PDF pages as images.', { path: requiredPath, pages, dpi: { type: 'integer' } },
    ['path', 'pages'], async (a, e) => {
      const service = ctx.get('attachments')
      if (!service) throw Error('Image attachment service is unavailable')
      const route = e.agent.session.requestHeader()?.config ?? e.agent.options
      const info = await ctx.get('llm')?.resolveModelInfo(route.provider, route.model, e.signal)
      if (!info?.inputModalities?.includes('image')) throw Error('Visual review requires a model with image input')
      const shots = await screenshots(await read(a.path, e), a.pages, a.dpi, service.imageLimits)
      const refs = await service.saveImages(shots.map(s => ({ data: s.imageBuffer, mediaType: 'image/png', name: 'page-' + s.pageNum + '.png' })))
      return { images: refs.map((ref, i) => ({ page: shots[i].pageNum, ref })) }
    }, { schema: { type: 'object' }, render: (_, value) => value.images.flatMap(({ page, ref }) =>
      [{ type: 'text', text: 'Page ' + page }, { type: 'image', attachment: ref }]) })

  tool('pdf_translate', 'Translate a PDF with BabelDOC using the Transo account. Returns a session job id.',
    { path: requiredPath, targetLang: { type: 'string' }, mode: { type: 'string', enum: ['both', 'mono', 'dual'] } },
    ['path', 'targetLang'], async (a, e) => {
      const jobs = ctx.get('jobs')
      if (!jobs) throw Error('Translation requires the jobs service')
      const { key, model } = await translationAccount(ctx, e.agent)
      const bytes = await read(a.path, e)
      checkPdf(bytes)
      const jobId = jobs.start({ kind: 'pdf-translate', owner: e.agent.session.id, label: 'Translate ' + basename(a.path),
        run(job) {
          const controller = new AbortController()
          const done = (async () => {
            try {
              job.updateProgress('Starting BabelDOC')
              const files = await translate(bytes, { ...a, model, key, signal: controller.signal, progress: line => job.updateProgress(line) })
              const paths = {}
              for (const [kind, pdf] of Object.entries(files)) paths[kind] = await save(e.agent, kind + '.pdf', pdf)
              controller.signal.throwIfAborted()
              return { status: 'completed', result: JSON.stringify(paths) }
            } catch (error) { return { status: controller.signal.aborted ? 'killed' : 'failed', detail: error.message } }
          })()
          return { cancel: () => controller.abort(), done }
        } })
      return { jobId }
    })

  tool('pdf_reader', 'Create a bilingual reader link for two workspace PDFs. Optionally open a cited page and highlight matching source text.',
    { path: requiredPath, translatedPath: requiredPath, page: { type: 'integer' }, quote: { type: 'string' } },
    ['path', 'translatedPath'], async (a, e) => {
      const src = await resolveFile(a.path, e)
      const dst = await resolveFile(a.translatedPath, e)
      const source = await ctx.fs.readBytes(src, e.signal, 64 * 1024 ** 2)
      const translated = await ctx.fs.readBytes(dst, e.signal, 64 * 1024 ** 2)
      checkPdf(translated)
      const [p] = await extract(source, { pages: [a.page ?? 1], query: a.quote })
      if (a.quote && !p.items.length) throw Error(p.hasExtractedText
        ? '本页未匹配到引文。请缩短为同一行内的原文短语，或核对页码。'
        : '本页没有提取到文字。请先查看原页图像或尝试 OCR。')
      const manifest = { version: 1, original: ctx.fs.processPath(src), translation: ctx.fs.processPath(dst), page: p.page,
        hashes: [digest(source), digest(translated)], quote: a.quote ?? '', boxes: a.quote ? p.items.map(i =>
          [i.x / p.width, i.y / p.height, i.width / p.width, i.height / p.height]) : [] }
      return { file: await save(e.agent, 'citation-p' + p.page + '.pdfpair', JSON.stringify(manifest)) }
    })
}
