import React, { useEffect, useState, useRef } from 'react'
import { WordDocument } from './word-document.jsx'
import { WordLookup } from './word-lookup.jsx'
import { ReaderView } from './reader-view.jsx'
import readerCss from './reader.css'
import translateButtonCss from './translate-button.css'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'

const id = '@transo/transo-pdf-kit/reader'
class BinaryDataFactory {
  async fetch({ kind, filename }) {
    const encoded = PDF_ASSETS[kind]?.[filename]
    if (typeof encoded !== 'string') throw Error('Missing PDF asset ' + filename)
    return Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
  }
}

function pdfOptions(workerUrl) {
  GlobalWorkerOptions.workerSrc = workerUrl
  return { BinaryDataFactory, useWorkerFetch: false, isEvalSupported: false, cMapUrl: 'cmaps/',
    cMapPacked: true, standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/' }
}

function openPdfBytes(bytes) {
  const url = URL.createObjectURL(new Blob([PDF_WORKER], { type: 'text/javascript' }))
  const task = getDocument({ data: bytes, ...pdfOptions(url) })
  return { promise: task.promise, async destroy() { try { await task.destroy() } finally { URL.revokeObjectURL(url) } } }
}

function Reader({ content, resourceAddress, readPdf, t }) {
  const [state, setState] = useState(null)
  useEffect(() => {
    const stop = new AbortController()
    const loads = new Set()
    let workerUrl
    setState(null)
    ;(async () => {
      if (content.kind !== 'bytes') throw Error(t('invalid'))
      const m = JSON.parse(new TextDecoder().decode(content.data))
      if (m.version !== 1 || !Number.isInteger(m.page) || m.page < 1 || !Array.isArray(m.boxes) || m.boxes.length > 120 ||
        !m.boxes.every(b => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))) throw Error(t('invalid'))
      workerUrl = URL.createObjectURL(new Blob([PDF_WORKER], { type: 'text/javascript' }))
      async function loadPdf(path, expectedHash) {
        const data = await readPdf(resourceAddress, path, stop.signal)
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
        if (Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== expectedHash) throw Error(t('changed'))
        stop.signal.throwIfAborted()
        const load = getDocument({ data, ...pdfOptions(workerUrl) })
        loads.add(load)
        return load.promise
      }
      let docs = await Promise.all([m.original, m.translation].map((path, i) => loadPdf(path, m.hashes?.[i])))
      if (m.page > docs[0].numPages || docs[0].numPages !== docs[1].numPages) throw Error(t('misaligned'))
      const address = /^dsh-resource:\/\/file\/session\/([^/]+)\/(.*)$/.exec(resourceAddress)
      const pair = address && decodeURIComponent(address[2])
      const managed = pair && /(?:^|[/\\])storages[/\\]transo-pdf-kit[/\\][a-f0-9]{64}[/\\]/.test(pair)
      const session = address && decodeURIComponent(address[1])
      let issues = [], hash = m.hashes[1], busy = false, initial = true
      function lookup(text, context, signal) {
        return previewRequest('lookup', session, m.original, undefined, signal, { text, context })
      }
      function show(extra = {}) {
        if (!stop.signal.aborted) setState({ docs, m, issues, lookup, retry: managed ? repair : undefined, ...extra })
      }
      async function sync(result, requestedPage) {
        while (result.state === 'running') {
          show({ pending: result.page ?? true, notice: result.phase ? t(result.phase) : undefined })
          await new Promise(resolve => setTimeout(resolve, 1000))
          stop.signal.throwIfAborted()
          result = await previewRequest('inspect', session, m.original, undefined, stop.signal)
        }
        if (result.state === 'failed') throw Error(result.error || t('failed'))
        if (result.pair?.replaceAll('\\', '/') !== pair.replaceAll('\\', '/') || result.hashes?.[0] !== m.hashes[0]) throw Error(t('changed'))
        if (hash !== result.hashes[1]) {
          const updated = await loadPdf(result.translation, result.hashes[1])
          if (updated.numPages !== docs[0].numPages) throw Error(t('misaligned'))
          const old = docs[1]
          docs = [docs[0], updated]
          hash = result.hashes[1]
          loads.delete(old.loadingTask)
          await old.loadingTask.destroy()
        }
        issues = result.issues || []
        if (initial && !m.boxes.length && issues.length) m.page = issues[0].page
        initial = false
        const message = result.error && Number.isInteger(result.errorPage)
          ? t('pageError').replace('{page}', result.errorPage) + result.error : result.error
        show({ notice: message || (requestedPage && !issues.some(issue => issue.page === requestedPage) ? t('repaired').replace('{page}', requestedPage) : undefined) })
      }
      async function repair(page) {
        if (busy || stop.signal.aborted) return
        busy = true
        show({ pending: page })
        try {
          await sync(await previewRequest('repair', session, m.original, undefined, stop.signal, { page, translationHash: hash }), page)
        } catch (error) { show({ notice: t('pageError').replace('{page}', page) + error.message }) }
        finally { busy = false }
      }
      if (managed) {
        busy = true
        try { await sync(await previewRequest('inspect', session, m.original, undefined, stop.signal)) }
        catch (error) { show({ notice: error.message }) }
        finally { busy = false }
      } else show()

    })().catch(error => { if (!stop.signal.aborted) setState({ error: String(error) }) })
    return () => {
      stop.abort()
      void Promise.allSettled(Array.from(loads, task => task.destroy())).then(() => { if (workerUrl) URL.revokeObjectURL(workerUrl) })
    }
  }, [content, resourceAddress, readPdf])
  if (!state || state.error) return <p role="status">{state?.error || t('loading')}</p>
  return <ReaderView lookup={state.lookup} docs={state.docs} manifest={state.m} issues={state.issues} pending={state.pending} retry={state.retry} notice={state.notice} t={t}/>
}

const translateGlyphs = {
  partial: 'M12 4 2.8 20h18.4L12 4Zm0 6v4m0 3v.2',
  ready: 'M3 5h12m-6-3v3m4 0c-1 5-4 9-9 12m2-9c1 3 3 5 6 7m1 6 4.5-11L22 21m-7.5-4h6',
  sending: 'M21 12a9 9 0 1 1-9-9',
  sent: 'm4 12 5 5L20 6',
  retry: 'M3 4v6h6M3.5 10a8.5 8.5 0 1 1 .5 6',
}

async function previewRequest(op, sessionId, path, id, signal, details) {
  const response = await fetch('api/pdfKit.translation', {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, sessionId, path, id, ...details }),
  })
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('PDF service unavailable (HTTP ' + response.status + ')')
  const result = await response.json()
  if (!response.ok) throw Error(result.error)
  return result
}

function TranslateButton({ absolutePath, scope, openReader, t }) {
  const [task, setTask] = useState({ state: 'checking' })
  const [busy, setBusy] = useState(false)
  const active = useRef(null)
  // An explicit action supersedes a pending status read. Leaving the preview
  // stops the browser request, while the host keeps translating.
  async function request(op, id, open = false) {
    if (active.current?.mutation && op !== 'inspect') return
    active.current?.controller.abort()
    const controller = new AbortController()
    active.current = { controller, mutation: op !== 'inspect' }
    if (op !== 'inspect') setBusy(true)
    try {
      const next = await previewRequest(op, scope, absolutePath, id, controller.signal)
      if (controller.signal.aborted) return
      setTask(next)
      if (open && (next.state === 'complete' || next.state === 'partial')) openReader(next.pair)
    } catch (error) {
      if (!controller.signal.aborted) setTask({ state: 'disconnected', error: error.message })
    } finally {
      if (!controller.signal.aborted) { active.current = null; setBusy(false) }
    }
  }
  useEffect(() => {
    void request('inspect')
    return () => active.current?.controller.abort()
  }, [scope, absolutePath])
  useEffect(() => {
    if (task.state !== 'running' || busy) return
    const timer = setTimeout(() => { if (!active.current) void request('inspect') }, 1200)
    return () => clearTimeout(timer)
  }, [task, busy])

  const running = task.state === 'running'
  const complete = task.state === 'complete'
  const partial = task.state === 'partial'
  const failed = task.state === 'failed' || task.state === 'disconnected'
  const glyph = running || busy || task.state === 'checking' ? 'sending' : partial ? 'partial' : complete ? 'sent' : failed ? 'retry' : 'ready'
  const phase = running && task.phase
  const label = busy ? t('updating') : partial ? t('reviewPages').replace('{n}', task.issues.length) : t(phase || task.state)
  const status = task.error || (phase && phase !== 'running' ? t(phase) : running ? task.progress : '') || label
  const percent = running && (!phase || phase === 'running') ? task.progress?.match(/\d+%/)?.[0] : undefined
  function activate() {
    if (busy || running || task.state === 'checking') return
    if (complete || partial || task.state === 'disconnected') void request('inspect', undefined, complete || partial)
    else void request('start')
  }
  return <>
    <button className="transo-pdf-translate" data-state={glyph} type="button"
      onClick={activate} aria-disabled={busy || running || task.state === 'checking'}
      title={task.state === 'idle' ? t('translateHint') : partial ? t('reviewHint') : status}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={translateGlyphs[glyph]} />
      </svg>
      <span>{label}{percent && ' ' + percent}</span>
      {partial && <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m6 4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>}
    </button>
    {running && <button type="button" className="transo-pdf-translate" aria-disabled={busy}
      onClick={() => { if (!busy) void request('cancel', task.id) }}>{t('cancel')}</button>}
    <span role="status" className={task.error && !partial ? 'transo-pdf-translate-error' : 'transo-pdf-translate-status'} title={task.error}>
      {status}
    </span>
  </>
}

function TranslateAction(props) {
  if (!/\.pdf$/i.test(props.absolutePath)) return null
  const key = JSON.stringify([props.scope, props.absolutePath])
  return <React.Fragment key={key}><TranslateButton {...props} />
    <WordLookup t={props.t} lookup={(text, context, signal) =>
      previewRequest('lookup', props.scope, props.absolutePath, undefined, signal, { text, context })}/>
  </React.Fragment>
}

export const inject = ['documentPreviews','slots','locale','remote','remote.workspaceFiles','sidebarRight']
export function apply(ctx) {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.pluginCss = '@transo/transo-pdf-kit/translate'
    style.textContent = translateButtonCss + '\n' + readerCss
    document.head.append(style)
    return () => style.remove()
  })
  const ns = 'transoPdfReader'
  const en = { title: 'Bilingual PDF', original: 'Original', translation: 'Translation', loading: 'Opening PDFs…', invalid: 'Invalid reader file', misaligned: 'Use a translation with one page per source page.', changed: 'PDF changed. Recreate the citation.' }
  const zh = { title: '双语 PDF', original: '原文', translation: '译文', loading: '正在打开 PDF…', invalid: '阅读器文件无效', misaligned: '请选择与原文页数对应的单语译文。', changed: 'PDF 内容已变更，请重新生成引用。' }
  Object.assign(en, { both: 'Side by side', layout: 'Reading layout', page: 'Page', previous: 'Previous page', next: 'Next page', zoom: 'Zoom', fit: 'Fit width', idle: 'Translate to Chinese', translateHint: 'Translate into Simplified Chinese with Transo. First use prepares components while you read.',
    checking: 'Checking translation…', updating: 'Please wait…', running: 'Translating', complete: 'Open bilingual reader',
    failed: 'Retry translation', disconnected: 'Refresh status', cancel: 'Cancel', noSession: 'Open the source session to read this translation.' })
  Object.assign(zh, { both: '对照', layout: '阅读方式', page: '页码', previous: '上一页', next: '下一页', zoom: '缩放', fit: '适合宽度', idle: '翻译并对照阅读', translateHint: '使用 Transo 翻译全文。首次翻译会自动准备组件，期间可继续阅读。',
    checking: '检查译文…', updating: '处理中…', running: '正在翻译', complete: '打开双语对照',
    failed: '重试翻译', disconnected: '刷新状态', cancel: '取消', noSession: '请在原文所属的会话中打开译文。' })
  Object.assign(en, { checkRuntime: 'Checking translation components', downloadRuntime: 'Downloading translation components',
    prepareRuntime: 'Preparing translation components', installRuntime: 'Installing translation components',
    prepareAssets: 'Preparing layout resources', loadLayout: 'Loading layout model', startEngine: 'Starting translation engine', saveTranslation: 'Saving translation' })
  Object.assign(zh, { checkRuntime: '检查翻译组件', downloadRuntime: '正在下载翻译组件', prepareRuntime: '正在准备翻译组件',
    installRuntime: '正在安装翻译组件', prepareAssets: '正在准备版面资源', loadLayout: '正在加载版面模型', startEngine: '正在启动翻译引擎', saveTranslation: '正在保存译文' })
  Object.assign(en, { reviewPages: 'Review translation ({n})', reviewHint: 'Open the bilingual reader at a possible translation gap',
    pageRange: 'Pages {pages}', partialBody: 'Some paragraphs are still in English', locate: 'Locate passage', retryPage: 'Retranslate page',
    retryingPage: 'Retranslating page…', pageError: 'Page {page} · ', retryingNumber: 'Retranslating page {page}…', repaired: 'Page {page} translation updated', locateCitation: 'Show citation · p. {page}' })
  Object.assign(zh, { reviewPages: '{n} 页疑似漏译', reviewHint: '在双语对照中查看疑似漏译的段落',
    pageRange: '第 {pages} 页', partialBody: '部分段落仍为英文', locate: '定位段落', retryPage: '重译本页',
    retryingPage: '正在重译本页…', pageError: '第 {page} 页 · ', retryingNumber: '正在重译第 {page} 页…', repaired: '第 {page} 页译文已更新', locateCitation: '定位引文 · 第 {page} 页' })
  Object.assign(en, { lookup: 'Translate selection', lookupHint: 'Translate the selected text using Transo', lookingUp: 'Translating…',
    closeLookup: 'Close translation', retryLookup: 'Retry', lookupFailed: 'Could not translate this selection.' })
  Object.assign(zh, { lookup: '翻译选中文本', lookupHint: '使用 Transo 翻译整个选区', lookingUp: '正在翻译选区…',
    closeLookup: '关闭译文', retryLookup: '重试', lookupFailed: '翻译失败，请重试。' })
  Object.assign(zh, { wordTitle: 'Word 转 PDF', wordPreparing: '正在生成 PDF 预览…', wordSave: '保存为 PDF', wordSaving: '正在保存…',
    wordOpen: '打开 PDF', wordRefresh: '重新转换', wordFonts: '缺少 {n} 种字体', wordFontHelp: '换行、分页或公式可能有变化。可以保存当前效果，或在运行 Transo 的主机上补齐字体后重新转换。',
    wordInfo: '文档信息', wordLegacy: '旧版 .doc 格式不支持字体检查。', wordChanged: '原文已变更，请重新转换后保存。', wordUnavailable: 'Word 转换服务尚未加载，请重新启动 Transo 应用与 Host。', wordSaved: 'PDF 已保存', wordRequested: '已请求下载 PDF' })
  Object.assign(en, { wordTitle: 'Word to PDF', wordPreparing: 'Preparing PDF preview…', wordSave: 'Save as PDF', wordSaving: 'Saving…',
    wordOpen: 'Open PDF', wordRefresh: 'Convert again', wordFonts: '{n} missing fonts', wordFontHelp: 'Line breaks, pages or formulas may differ. Save this preview, or install the fonts on the Transo host and convert again.',
    wordInfo: 'Document info', wordLegacy: 'Font checks are unavailable for legacy .doc files.', wordChanged: 'The Word file has changed. Convert it again before saving.', wordUnavailable: 'Restart the Transo app and host to load the Word conversion service.', wordSaved: 'PDF saved', wordRequested: 'PDF download requested' })
  ctx.effect(() => ctx.locale.register(ns, { en, zh }))
  ctx.effect(() => ctx.documentPreviews.register({ id, extensions: ['pdfpair'], loading: 'bytes-complete', title: () => ctx.locale.bind(ns)('title') }))
  async function readPdf(address, path, signal) {
    const match = /^dsh-resource:\/\/file\/session\/([^/]+)\//.exec(address)
    if (!match || typeof path !== 'string' || !path.toLowerCase().endsWith('.pdf')) throw Error(ctx.locale.bind(ns)('invalid'))
    const result = await ctx.remote.workspaceFiles.readBytes(decodeURIComponent(match[1]), path, {}, signal)
    if (!result.ok) throw Error(result.error.message)
    if (!result.value.eof) throw Error('PDF exceeds workspace preview limit')
    return result.value.data
  }
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register(
    { name: 'sidebar.right.tab.document', key: id, locale: ns, inject: () => ({ readPdf }) }, Reader)))
  ctx.inject(['fileActions'], scope => {
    const wordId = '@transo/transo-pdf-kit/word'
    scope.effect(() => scope.documentPreviews.register({ id: wordId, extensions: ['doc', 'docx'], binaryExtensions: ['doc', 'docx'],
      loading: 'renderer', wrap: false, title: () => scope.locale.bind(ns)('wordTitle') }))
    scope.effect(() => scope.slots.inject('sidebar.right.tab.document', () => scope.slots.register({
      name: 'sidebar.right.tab.document', key: wordId, locale: ns, inject: sessionId => ({
        loadDocument: openPdfBytes,
        async prepare(address, signal, refresh) {
          const parsed = /^dsh-resource:\/\/file\/session\/([^/]+)\/(.*)$/.exec(address)
          if (!parsed || decodeURIComponent(parsed[1]) !== sessionId) throw Error(scope.locale.bind(ns)('noSession'))
          const path = decodeURIComponent(parsed[2])
          const response = await fetch('api/pdfKit.wordPreview', { method: 'POST', credentials: 'same-origin', signal,
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, path, refresh }) })
          if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) {
            throw Error(scope.locale.bind(ns)('wordUnavailable'))
          }
          const file = await response.json()
          if (!response.ok) throw Error(file.error)
          return { ...file, source: path, legacy: /\.doc$/i.test(path), bytes: await readPdf(address, file.path, signal) }
        },
        async save(file, signal) {
          const current = await scope.remote.workspaceFiles.stat(sessionId, file.source, signal)
          signal.throwIfAborted()
          if (!current.ok) throw Error(current.error.message)
          if (current.value.version !== file.version) throw Error(scope.locale.bind(ns)('wordChanged'))
          return scope.fileActions.save({ url: file.path, name: file.name, mediaType: 'application/pdf',
            read: async () => new Blob([file.bytes], { type: 'application/pdf' }) }, scope.fileActions.canSaveAs ? 'saveAs' : 'download')
        },
        openPdf: path => openFile(sessionId, path),
        lookup: (path, text, context, signal) => previewRequest('lookup', sessionId, path, undefined, signal, { text, context }),
      }),
    }, WordDocument)))
  })
  function openFile(scope, path) {
    if (ctx.sidebarRight.mounted.getSnapshot() !== scope) throw Error(ctx.locale.bind(ns)('noSession'))
    const segments = path.replaceAll('\\', '/').split('/').map(encodeURIComponent)
    ctx.sidebarRight.openResource('dsh-resource://file/session/' + encodeURIComponent(scope) + '/' + segments.join('/'))
  }
  const actions = 'sidebar.right.tab.document.actions'
  ctx.effect(() => ctx.slots.inject(actions, () => ctx.slots.register({
    name: actions, id: 'transo-pdf-translate', locale: ns,
    inject: scope => ({ scope, openReader: path => openFile(scope, path) }),
  }, TranslateAction)))
}
