import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { maxContextLength, selectionChunks } from './word-translation.js'

function selectedText(owner) {
  const selection = owner.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const { startContainer: start, endContainer: end } = range
  const selector = '.transo-reader-text, [data-pdf-text]'
  const layerOf = node => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(selector)
  const layer = layerOf(start), lastLayer = layerOf(end)
  if (!layer || !lastLayer || !owner.contains(layer) || !owner.contains(lastLayer)) return
  const layers = layer === lastLayer ? [layer] : [...owner.querySelectorAll(selector)].filter(el => range.intersectsNode(el))
  const text = layers.map(el => {
    const part = range.cloneRange()
    if (el !== layer) part.setStart(el, 0)
    if (el !== lastLayer) part.setEnd(el, el.childNodes.length)
    const fragment = part.cloneContents()
    fragment.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
    fragment.querySelectorAll('p, div').forEach(block => block.append('\n'))
    return fragment.textContent.trim()
  }).filter(Boolean).join('\n\n')
  if (!text) return
  const rect = range.getBoundingClientRect()
  if (!rect.width || !rect.height) return

  function surrounding(node, offset, before) {
    if (node.nodeType !== Node.TEXT_NODE || text.length >= maxContextLength - 2) return ''
    const limit = Math.floor((maxContextLength - text.length - 2) / 2)
    let excerpt = before ? node.data.slice(0, offset).slice(-limit) : node.data.slice(offset, offset + limit)
    const walk = document.createTreeWalker(layerOf(node), NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: el => el.nodeType === Node.TEXT_NODE || el.nodeName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    })
    walk.currentNode = node
    while (excerpt.length < limit) {
      const next = before ? walk.previousNode() : walk.nextNode()
      if (!next) break
      const part = next.nodeName === 'BR' ? ' ' : next.textContent
      excerpt = before ? part + excerpt : excerpt + part
    }
    return before ? excerpt.slice(-limit).split(/[。！？!?]|\.\s/u).at(-1) : excerpt.slice(0, limit).split(/(?<=[。！？!?])|(?<=\.)\s/u)[0]
  }
  const context = text.length >= maxContextLength ? '' : (surrounding(start, range.startOffset, true) + text + surrounding(end, range.endOffset, false)).trim()
  return { text, context, rect, layer }
}

export function WordLookup({ lookup, t }) {
  const mount = useRef(null), panel = useRef(null), active = useRef(null)
  const [selection, setSelection] = useState(null)
  const [result, setResult] = useState(null)

  function dismiss() {
    active.current?.abort()
    active.current = null
    setSelection(null)
    setResult(null)
  }

  useEffect(() => {
    // Normal PDF previews supply the file-action slot, bilingual previews own their reader.
    const owner = mount.current.closest('.transo-reader, [data-textpreview-url]')
    if (!owner) return
    const doc = owner.ownerDocument
    let frame
    function update() {
      if (panel.current?.contains(doc.activeElement) || panel.current?.contains(doc.getSelection()?.anchorNode)) return
      const next = selectedText(owner)
      if (!next) { dismiss(); return }
      active.current?.abort()
      active.current = null
      setResult(null)
      setSelection(next)
    }
    function schedule() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    function outside(event) {
      if (!panel.current?.contains(event.target)) dismiss()
    }
    function escape(event) { if (event.key === 'Escape') dismiss() }
    function scrolled(event) { if (!panel.current?.contains(event.target)) dismiss() }
    doc.addEventListener('selectionchange', schedule)
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('keydown', escape)
    doc.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', dismiss)
    return () => {
      cancelAnimationFrame(frame)
      doc.removeEventListener('selectionchange', schedule)
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('keydown', escape)
      doc.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', dismiss)
      active.current?.abort()
    }
  }, [])

  useLayoutEffect(() => {
    if (!selection) return
    const el = panel.current
    el.showPopover?.()
    function position() {
      const { rect } = selection
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight
      const below = rect.bottom + 5
      el.style.left = Math.max(4, Math.min(rect.left, w - el.offsetWidth - 4)) + 'px'
      el.style.top = Math.max(4, Math.min(below + el.offsetHeight <= h ? below : rect.top - el.offsetHeight - 5, h - el.offsetHeight - 4)) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(el)
    return () => observer.disconnect()
  }, [selection, result])

  async function query() {
    if (active.current || !selection?.layer.isConnected) return
    const controller = new AbortController()
    active.current = controller
    setResult({ pending: true })
    try {
      const translated = []
      for (const chunk of selectionChunks(selection.text)) {
        if (!chunk.trim()) continue
        const { definition } = await lookup(chunk, selection.context, controller.signal)
        if (controller.signal.aborted) return
        translated.push(definition)
      }
      setResult({ definition: translated.join('\n\n') })
    } catch (error) {
      if (!controller.signal.aborted) setResult({ error: error.message || t('lookupFailed') })
    } finally { if (active.current === controller) active.current = null }
  }

  return <><span hidden ref={mount}/>{selection && <div ref={panel} popover="manual" data-expanded={Boolean(result)} className="transo-word-lookup"
    role="group" aria-label={t('lookup')} onMouseDown={e => { if (e.target.closest('button')) e.preventDefault() }}>
    {!result ? <button type="button" title={t('lookupHint')} onClick={query}>{t('lookup')}</button> :
      <><div className="transo-word-heading"><strong dir="auto">{selection.text}</strong>
        <button type="button" onClick={dismiss} aria-label={t('closeLookup')}>×</button></div>
        <p role="status" dir="auto" data-error={Boolean(result.error)}>{result.pending ? t('lookingUp') : result.error || result.definition}</p>
        {result.error && <button type="button" onClick={query}>{t('retryLookup')}</button>}</>}
  </div>}</>
}
