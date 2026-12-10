import { launchPrintBrowser } from './runtime.js'
import { LiteParse } from '@llamaindex/liteparse'

/** Only inline styles, fonts and images from the supplied source enter the print context. */
export async function buildPdf(html, signal, progress) {
  signal?.throwIfAborted()
  const browser = await launchPrintBrowser(signal, progress)
  const close = () => { void browser.close().catch(() => {}) }
  signal?.addEventListener('abort', close, { once: true })
  try {
    signal?.throwIfAborted()
    const page = await browser.newPage({ javaScriptEnabled: false, serviceWorkers: 'block', offline: true,
      viewport: { width: 650, height: 960 } })
    await page.route('**/*', route => route.abort())
    await page.emulateMedia({ media: 'print' })
    const policy = '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; font-src data:; base-uri &apos;none&apos;; form-action &apos;none&apos;">'
    await page.setContent('<!doctype html>' + policy + html)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const missingImages = await page.evaluate(async () => {
      const images = [...document.images]
      const results = await Promise.all(images.map(async (img, i) => {
        if (!img.getClientRects().length || getComputedStyle(img).visibility === 'hidden') return
        img.loading = 'eager'
        try { await img.decode() } catch {
          return { issue: 'image-unavailable', image: i + 1, alt: img.alt.slice(0, 120) }
        }
      }))
      return results.filter(Boolean)
    })
    const overflow = await page.evaluate(() => {
      const warnings = []
      let heading
      for (const el of document.body.querySelectorAll('*')) {
        if (/^H[1-6]$/.test(el.tagName) && el.getClientRects().length) heading = el
        if (!el.clientWidth) continue
        const wideTable = el.tagName === 'TABLE' && el.parentElement.clientWidth > 0 &&
          el.getBoundingClientRect().width > el.parentElement.clientWidth + 2
        if (!wideTable && el.scrollWidth <= el.clientWidth + 2) continue
        const table = el.closest('table')
        const label = node => node?.textContent.trim().replace(/\s+/g, ' ').slice(0, 120) || undefined
        warnings.push({ issue: 'possible-horizontal-overflow', element: el.tagName,
          heading: label(heading), caption: label(table?.caption) })
        if (warnings.length === 12) break
      }
      return warnings
    })
    const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, outline: true, tagged: true })
    const parsed = await new LiteParse({ quiet: true, ocrEnabled: false, maxPages: 100, extractContentBounds: true }).parse(pdf)
    const warnings = [...overflow, ...missingImages]
    for (const p of parsed.pages) {
      if (!p.contentBounds && !p.text.trim()) warnings.push({ page: p.pageNum, issue: 'possibly-blank' })
      if (/\uFFFD/u.test(p.text)) warnings.push({ page: p.pageNum, issue: 'replacement-character' })
      if (p.pageNum > 1 && p.pageNum === parsed.totalPages && p.text.trim().split(/\n/u).length <= 3) warnings.push({ page: p.pageNum, issue: 'sparse-final-page' })
    }
    signal?.throwIfAborted()
    return { pdf, pageCount: parsed.totalPages, checkedPages: parsed.pages.length, warnings }
  } finally {
    signal?.removeEventListener('abort', close)
    await browser.close()
  }
}
