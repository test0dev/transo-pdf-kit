import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WordLookup } from './word-lookup.jsx'
import { TextLayer } from 'pdfjs-dist'

function Page({ doc, number, visible, boxes, quote, label, width, issue, retry, pending, t }) {
  const canvas = useRef(null)
  const textHost = useRef(null)
  const [ratio, setRatio] = useState(0.707)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const el = canvas.current, text = textHost.current
    return () => {
      el.removeAttribute('data-painted')
      el.width = el.height = 0
      text.replaceChildren()
    }
  }, [visible, doc, number])
  useEffect(() => {
    if (!visible) return
    let active = true
    let paint, layer
    const el = canvas.current
    const host = textHost.current
    async function draw() {
      setError('')
      const page = await doc.getPage(number)
      if (!active) return
      const natural = page.getViewport({ scale: 1 })
      setRatio(natural.width / natural.height)
      const displayWidth = el.getBoundingClientRect().width
      if (!displayWidth) return
      const scale = Math.min(2400 / natural.width, 3200 / natural.height,
        Math.max(1, displayWidth * (window.devicePixelRatio || 1) / natural.width))
      const viewport = page.getViewport({ scale })
      const next = document.createElement('canvas')
      next.width = Math.ceil(viewport.width)
      next.height = Math.ceil(viewport.height)
      try {
        paint = page.render({ canvas: next, viewport, background: '#fff' })
        await paint.promise
        if (!active) return
        // Resizing clears an opaque canvas to black. Resize and copy in one
        // task, after PDF.js has finished drawing every part of the new page.
        const context = el.getContext('2d', { alpha: false })
        el.width = next.width
        el.height = next.height
        context.drawImage(next, 0, 0)
        el.dataset.painted = 'true'
      } finally {
        next.width = next.height = 0
      }
      const textViewport = page.getViewport({ scale: displayWidth / natural.width })
      const container = document.createElement('div')
      container.className = 'transo-reader-text'
      container.style.setProperty('--total-scale-factor', textViewport.scale * textViewport.userUnit)
      host.replaceChildren(container)
      layer = new TextLayer({ container, viewport: textViewport, textContentSource: page.streamTextContent() })
      await layer.render()
    }
    draw().catch(err => { if (active) setError(String(err)) })
    return () => {
      active = false
      paint?.cancel()
      layer?.cancel()
    }
  }, [visible, doc, number, width])
  return <div className="transo-reader-paper" style={{ aspectRatio: ratio }}>
    <canvas ref={canvas} width={0} height={0} role="img" aria-label={label + ' · ' + number}/>
    <div ref={textHost} className="transo-reader-overlay"/>
    {boxes.map(([x,y,w,h], i) => <mark key={i} tabIndex={-1} aria-label={quote || label} style={{ left: x*100+'%', top: y*100+'%', width: w*100+'%', height: h*100+'%' }}/>)}
    {issue && <div className="transo-reader-match" aria-hidden="true" style={{
      left: issue.box[0]*100+'%', top: (issue.box[1]+issue.box[3])*100+'%', width: issue.box[2]*100+'%' }}/>}
    {issue && retry && <button className="transo-reader-repair" type="button" aria-disabled={Boolean(pending)}
      data-busy={pending === number} aria-label={t('retryPage') + ' · ' + number}
      title={t(pending === number ? 'retryingPage' : 'retryPage')}
      style={{ top: 'clamp(2px, '+issue.box[1]*100+'%, calc(100% - 26px))',
        [issue.box[0] <= 1 - issue.box[0] - issue.box[2] ? 'left' : 'right']: 1 }} onClick={() => { if (!pending) retry(number) }}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 4v6h6M4 10a8 8 0 1 1 .7 6"/></svg>
      <span>{t(pending === number ? 'retryingPage' : 'retryPage')}</span>
    </button>}
    {error && <span role="alert">{error}</span>}
  </div>
}

function PageRow({ docs, number, manifest, mode, width, adjacent, scroll, issue, retry, pending, t }) {
  const row = useRef(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: scroll.current, rootMargin: '600px 0px' })
    observer.observe(row.current)
    return () => observer.disconnect()
  }, [scroll])
  return <section ref={row} data-page={number} className="transo-reader-row" aria-label={t('page') + ' ' + number}>
    {docs.map((doc, i) => {
      const language = i ? 'translation' : 'original'
      if (mode !== 'both' && mode !== language) return null
      return <Page key={language} doc={doc} number={number} visible={visible || adjacent} width={width} label={t(language)}
        issue={i ? issue : undefined} retry={retry} pending={pending} t={t}
        quote={manifest.quote} boxes={!i && number === manifest.page ? manifest.boxes : []}/>
    })}
  </section>
}

// Rows share one scrollport. Keep the page and relative vertical position
// when a layout change alters every preceding page's height.
function readingPosition(top, rows) {
  let low = 0, high = rows.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (rows[mid].offsetTop <= top + 2) low = mid
    else high = mid - 1
  }
  const row = rows[low]
  return { page: low + 1, fraction: Math.max(0, (top - row.offsetTop) / Math.max(1, row.offsetHeight)) }
}

const zoomLevels = [1, 1.25, 1.5, 2]
export function ReaderView({ docs, manifest, issues = [], pending, retry, notice, actions, noticeBar, lookup, t }) {
  const root = useRef(null), scroll = useRef(null), pages = useRef(null)
  const heading = useRef(null)
  const anchor = useRef({ page: manifest.page, fraction: 0 })
  const first = useRef(true)
  const [width, setWidth] = useState(0)
  const [choice, setChoice] = useState(null)
  const [zoom, setZoom] = useState(1)
  const [page, setPage] = useState(manifest.page)
  const [draft, setDraft] = useState(null)
  const total = docs[0].numPages
  const mode = docs.length === 1 ? 'original' : choice || (width >= 880 ? 'both' : manifest.boxes.length ? 'original' : 'translation')
  useLayoutEffect(() => {
    const update = () => setWidth(root.current.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  function track() {
    if (!width) return
    const top = scroll.current.scrollTop + (heading.current?.offsetHeight || 0)
    anchor.current = readingPosition(top, pages.current.children)
    setPage(anchor.current.page)
  }
  useLayoutEffect(() => {
    if (!width) return
    const row = pages.current.children[anchor.current.page - 1]
    const start = row.offsetTop - (heading.current?.offsetHeight || 0)
    scroll.current.scrollTop = start + row.offsetHeight * anchor.current.fraction
    if (first.current) {
      first.current = false
      const mark = row.querySelector('mark, .transo-reader-repair')
      if (mark) {
        const offset = mark.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top
        scroll.current.scrollTop = Math.max(start, scroll.current.scrollTop + offset - scroll.current.clientHeight / 2)
      }
    }
  }, [mode, zoom, width])
  function go(number) {
    setDraft(null)
    if (!Number.isInteger(number)) return
    const dest = Math.min(total, Math.max(1, number))
    scroll.current.scrollTop = pages.current.children[dest - 1].offsetTop - (heading.current?.offsetHeight || 0)
    track()
  }
  const retryOrigin = useRef(null)
  async function retryFromReader(number) {
    const origin = document.activeElement
    if (origin?.matches('.transo-reader-repair')) retryOrigin.current = origin
    await retry(number)
  }
  useLayoutEffect(() => {
    if (!pending && retryOrigin.current) {
      if (!retryOrigin.current.isConnected && document.activeElement === document.body) scroll.current.focus({ preventScroll: true })
      retryOrigin.current = null
    }
  }, [pending])
  const [located, setLocated] = useState(null)
  const target = useRef(null)
  function locate() {
    const index = issues.findIndex(issue => issue.page === located)
    const next = issues[(index + 1) % issues.length]
    if (!next) return
    target.current = { page: next.page, selector: '.transo-reader-repair' }
    if (mode === 'original') setChoice('translation')
    setLocated(next.page)
    requestAnimationFrame(reveal)
  }
  function locateCitation() {
    target.current = { page: manifest.page, selector: 'mark' }
    if (mode === 'translation') setChoice('original')
    requestAnimationFrame(reveal)
  }
  function reveal() {
    if (!target.current || !scroll.current) return
    const row = pages.current.children[target.current.page - 1]
    const marker = row?.querySelector(target.current.selector)
    if (!marker) return
    marker.scrollIntoView({ block: 'center', inline: 'nearest' })
    const start = row.offsetTop - (heading.current?.offsetHeight || 0)
    scroll.current.scrollTop = Math.max(start, scroll.current.scrollTop)
    track()
    marker.focus({ preventScroll: true })
    target.current = null
  }
  useLayoutEffect(reveal, [mode, located])
  const ranges = []
  for (const issue of issues) {
    const last = ranges.at(-1)
    if (last && last[1] + 1 === issue.page) last[1] = issue.page
    else ranges.push([issue.page, issue.page])
  }
  const pageRanges = ranges.map(([start, end]) => start === end ? String(start) : start + '–' + end)
  const columns = mode === 'both' ? ['original','translation'] : [mode]
  return <div ref={root} className="transo-reader" data-mode={mode}>
    <WordLookup key={[manifest.hashes?.[0], mode, zoom, width].join('/')} lookup={lookup} t={t}/>
    <div className="transo-reader-controls">
      {actions}
      {docs.length > 1 && <div className="transo-reader-switch" role="group" aria-label={t('layout')}>
        {['both','original','translation'].map(value => <button type="button" key={value}
          aria-pressed={mode === value} onClick={() => setChoice(value)}>{t(value)}</button>)}
      </div>}
      <div className="transo-reader-navigation">
        <button type="button" aria-label={t('previous')} title={t('previous')} disabled={page <= 1} onClick={() => go(page-1)}>‹</button>
        <form onSubmit={e => { e.preventDefault(); if (draft?.trim()) go(Number(draft)); else setDraft(null) }}>
          <input aria-label={t('page')} inputMode="numeric" value={draft ?? page} onFocus={e => e.target.select()}
            onChange={e => setDraft(e.target.value)} onBlur={() => setDraft(null)} style={{ width: Math.max(2, String(total).length) + 'ch' }}/>
          <span> / {total}</span>
        </form>
        <button type="button" aria-label={t('next')} title={t('next')} disabled={page >= total} onClick={() => go(page+1)}>›</button>
      </div>
      <select aria-label={t('zoom')} title={t('zoom')} value={zoom} onChange={e => setZoom(Number(e.target.value))}>
        {zoomLevels.map(z => <option value={z} key={z}>{z === 1 ? t('fit') : z*100 + '%'}</option>)}
      </select>
    </div>
    {noticeBar}
    {manifest.boxes.length > 0 && <div className="transo-reader-citation">
      <button type="button" onClick={locateCitation}>{t('locateCitation').replace('{page}', manifest.page)}</button>
      {typeof manifest.quote === 'string' && manifest.quote && <q title={manifest.quote}>{manifest.quote}</q>}
    </div>}
    {(issues.length > 0 || notice) && <div className="transo-reader-review">
      <span role="status">{pending ? notice || (Number.isInteger(pending) ? t('retryingNumber').replace('{page}', pending) : t('running')) : notice || t('partialBody')}
        {issues.length > 0 && !pending && <small title={pageRanges.join(', ')}>{t('pageRange').replace('{pages}',
          pageRanges.slice(0, 3).join(', ') + (pageRanges.length > 3 ? '…' : ''))}</small>}</span>
      {issues.length > 0 && <button type="button" onClick={locate}>{t('locate')}
        <span aria-hidden="true"> ↓</span></button>}
    </div>}
    <div ref={scroll} className="transo-reader-scroll" onScroll={track} tabIndex={0} aria-label={t(docs.length === 1 ? 'wordTitle' : 'title')} role="region">
      <div className="transo-reader-sheets" style={{ width: zoom*100 + '%', '--columns': columns.length }}>
        {mode === 'both' && <div ref={heading} className="transo-reader-head">{columns.map(key => <span key={key}>{t(key)}</span>)}</div>}
        <div ref={pages}>{Array.from({ length: total }, (_, i) =>
          <PageRow key={i} number={i+1} adjacent={Math.abs(i+1-page) <= 1} scroll={scroll} docs={docs} manifest={manifest} issue={issues.find(issue => issue.page === i+1)} retry={retry && retryFromReader} pending={pending} t={t} mode={mode} width={width * zoom / columns.length}/>)}</div>
      </div>
    </div>
  </div>
}
