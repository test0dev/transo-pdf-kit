import { createHash } from 'node:crypto'
import { LiteParse } from '@llamaindex/liteparse'
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from 'pdf-lib'

export function checkPdf(bytes) {
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw Error('Expected PDF input')
}

export function pageList(pages, total, limit = 8) {
  const list = pages ?? [1]
  if (!Array.isArray(list) || !list.length || list.length > limit ||
      list.some(n => !Number.isInteger(n) || n < 1 || n > total)) throw Error('Select 1–' + limit + ' existing page numbers')
  return [...new Set(list)].sort((a, b) => a - b)
}

async function documentOf(bytes) {
  checkPdf(bytes)
  return PDFDocument.load(bytes, { updateMetadata: false })
}

function bookmarks(doc) {
  const key = PDFName.of
  const root = doc.catalog.lookupMaybe(key('Outlines'), PDFDict)
  const titles = []
  const visited = new Set()
  function walk(node, depth) {
    while (node && !visited.has(node) && titles.length < 200 && depth < 16) {
      visited.add(node)
      const title = node.lookup(key('Title'))
      titles.push({ depth, title: title instanceof PDFString || title instanceof PDFHexString ? title.decodeText().slice(0, 200) : '' })
      walk(node.lookupMaybe(key('First'), PDFDict), depth + 1)
      node = node.lookupMaybe(key('Next'), PDFDict)
    }
  }
  walk(root?.lookupMaybe(key('First'), PDFDict), 0)
  return titles
}

export async function inspect(bytes) {
  const doc = await documentOf(bytes)
  const sample = await new LiteParse({ quiet: true, targetPages: '1', ocrEnabled: false, includeComplexity: true }).parse(bytes)
  return { pageCount: doc.getPageCount(), title: doc.getTitle() ?? '', author: doc.getAuthor() ?? '',
    bookmarks: bookmarks(doc), firstPageComplexity: JSON.parse(JSON.stringify(sample.pages[0]?.complexity ?? null)) }
}

export function createExtractor() {
  const cache = new Map()
  return async (bytes, { pages, query, format = 'json', ocr = false } = {}) => {
    const doc = await documentOf(bytes)
    const selected = pageList(pages, doc.getPageCount())
    const targetPages = selected.join(',')
    const key = createHash('sha256').update(bytes).digest('hex') + ':' + JSON.stringify([targetPages, query, format, ocr])
    if (cache.has(key)) return cache.get(key)
    const parsed = await new LiteParse({ quiet: true, targetPages, ocrEnabled: ocr, outputFormat: 'markdown' }).parse(bytes)
    // Fold full-width ASCII without collapsing scientific subscripts or superscripts.
    const normalize = text => text.normalize('NFC').replace(/[！-～]/gu, char =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/\s+/gu, ' ').trim().toLowerCase()
    const needle = query && normalize(query)
    if (query && !needle) throw Error('Enter a phrase containing visible text')
    const result = parsed.pages.map(p => {
      const items = p.textItems.filter(i => !needle || normalize(i.text).includes(needle))
      const markdown = needle ? items.map(i => i.text).join('\n') : p.markdown || p.text
      return { page: p.pageNum, width: p.width, height: p.height, totalMatchingItems: items.length, hasExtractedText: p.textItems.some(i => i.text.trim()),
        ...(format === 'markdown' ? { markdown: markdown.slice(0, 6000), truncated: markdown.length > 6000 } :
          { items: items.slice(0, 120).map(({ text, x, y, width, height }) => ({ text: text.slice(0, 500), x, y, width, height })),
            truncated: items.length > 120 || items.some(i => i.text.length > 500) }) }
    })
    if (cache.size >= 12) cache.delete(cache.keys().next().value)
    cache.set(key, result)
    return result
  }
}

export async function screenshots(bytes, pages, dpi = 120, limits = {}) {
  const doc = await documentOf(bytes)
  const selected = pageList(pages, doc.getPageCount(), Math.min(4, limits.maxImagesPerMessage ?? 4))
  if (!Number.isInteger(dpi) || dpi < 36 || dpi > 300) throw Error('DPI must be between 36 and 300')
  for (const n of selected) {
    const { width, height } = doc.getPage(n - 1).getSize()
    if (width * height * (dpi / 72) ** 2 > Math.min(8e6, limits.maxImagePixels ?? Infinity) ||
        Math.max(width, height) * dpi / 72 > Math.min(8192, limits.maxImageDimension ?? Infinity)) throw Error('Page too large. Reduce DPI.')
  }
  const shots = await new LiteParse({ quiet: true, dpi, ocrEnabled: false }).screenshot(bytes, selected)
  if (shots.length !== selected.length || shots.some(s => s.imageBuffer.length > (limits.maxImageBytes ?? 12e6)) ||
      shots.reduce((n, s) => n + s.imageBuffer.length, 0) > (limits.maxMessageImageBytes ?? 24e6)) throw Error('Select fewer pages or reduce DPI')
  return shots
}
