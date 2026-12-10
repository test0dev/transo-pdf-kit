import React, { useEffect, useRef, useState } from 'react'
import { ReaderView } from './reader-view.jsx'

const firstPage = { page: 1, boxes: [] }

export function WordDocument(props) {
  const refreshed = useRef(null)
  if (props.content.kind !== 'renderer') return null
  return <WordRevision key={JSON.stringify([props.resourceAddress, props.content.revision])} {...props} refresh={refreshed.current === props.resourceAddress}
    reconvert={() => { refreshed.current = props.resourceAddress; props.content.reload() }}/>
}

function WordRevision({ content, refresh, reconvert, resourceAddress, prepare, loadDocument, save, openPdf, lookup, t }) {
  const [preview, setPreview] = useState(null)
  const [saveState, setSaveState] = useState({})
  const request = useRef(content)
  request.current = content
  const busy = useRef(false)
  const lifetime = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    let reader
    async function start() {
      const file = await prepare(resourceAddress, controller.signal, refresh)
      controller.signal.throwIfAborted()
      reader = loadDocument(file.bytes.slice())
      const doc = await reader.promise
      controller.signal.throwIfAborted()
      setPreview({ file, doc })
      request.current.loaded(file.version)
    }
    start().catch(error => {
      if (controller.signal.aborted) return
      setPreview({ error: error.message })
      request.current.failed()
    })
    return () => { controller.abort(); void reader?.destroy() }
  }, [resourceAddress, prepare, loadDocument, refresh])
  if (!preview) return <p className="transo-word-state" role="status">{t('wordPreparing')}</p>
  if (preview.error) return <div className="transo-word-state" role="alert">{preview.error} <button onClick={content.reload}>{t('retryLookup')}</button></div>
  const { file, doc } = preview
  async function saveCurrent() {
    if (busy.current) return
    busy.current = true
    setSaveState({ pending: true })
    const signal = lifetime.current.signal
    try {
      const result = await save(file, signal)
      if (!signal.aborted) setSaveState({ status: result.status })
    } catch (error) {
      if (!signal.aborted) setSaveState({ error: error.message })
    } finally { busy.current = false }
  }
  const saved = saveState.status === 'saved' || saveState.status === 'requested'
  const actions = <>
    <button type="button" className="transo-word-save" onClick={saveCurrent} disabled={saveState.pending}>{t(saveState.pending ? 'wordSaving' : 'wordSave')}</button>
    <button type="button" onClick={reconvert}>{t('wordRefresh')}</button>
    {saved && <button type="button" onClick={() => openPdf(file.path)}>{t('wordOpen')}</button>}
  </>
  const showNotice = file.missingFonts.length > 0 || file.legacy || saved || saveState.error
  const noticeBar = showNotice && <div className="transo-word-notices">
    {file.missingFonts.length > 0 && <details className="transo-word-fonts">
      <summary>{t('wordFonts').replace('{n}', file.missingFonts.length)}</summary>
      <ul>{file.missingFonts.map(font => <li key={font}>{font}</li>)}</ul><p>{t('wordFontHelp')}</p>
    </details>}
    {file.legacy && <details><summary>{t('wordInfo')}</summary><p>{t('wordLegacy')}</p></details>}
    {saveState.error && <span role="alert">{saveState.error}</span>}
    {saved && <span role="status">{t(saveState.status === 'requested' ? 'wordRequested' : 'wordSaved')}</span>}
  </div>
  return <ReaderView docs={[doc]} manifest={firstPage} actions={actions} noticeBar={noticeBar}
    lookup={(text, context, signal) => lookup(file.path, text, context, signal)} t={t}/>
}
