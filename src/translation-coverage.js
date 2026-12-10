import { LiteParse } from '@llamaindex/liteparse'

const references = /^\s*(?:\d+\.?\s+)?(?:references|bibliography|literature cited|参考文献)\s*$/i
const proseWord = /^(?:a|an|the|of|to|for|with|and|that|was|were|this|are|in|from|by)$/

function tokens(text) {
  return text.normalize('NFKC').toLowerCase().match(/[a-z]+|[\p{Script=Han}]+/gu) ?? []
}

// Look for substantial verbatim prose. Individual names, acronyms, figure
// pixels and bibliographic entries are poor evidence of a missing translation.
export async function untranslatedLocations(original, translated) {
  const parse = bytes => new LiteParse({ quiet: true, ocrEnabled: false }).parse(bytes)
  const [source, output] = await Promise.all([parse(original), parse(translated)])
  const pages = []
  for (const [index, page] of source.pages.entries()) {
    const lines = page.textItems.map(item => item.text)
    const end = lines.findIndex(text => references.test(text))
    const words = tokens((end < 0 ? lines : lines.slice(0, end)).join(' '))
    const phrases = new Set()
    for (let i = 0; i + 8 <= words.length; i++) {
      const window = words.slice(i, i + 8)
      if (window.some(word => proseWord.test(word)) && window.every(word => /^[a-z]+$/.test(word))) {
        phrases.add(window.join(' '))
      }
    }
    const translatedPage = output.pages[index]
    if (!translatedPage) continue
    const result = [], items = []
    for (const item of translatedPage.textItems) {
      for (const word of tokens(item.text)) {
        result.push(word)
        items.push(item)
      }
    }
    let matched = 0, countedUntil = 0, start = 0, longest = 0, anchor
    for (let i = 0; i + 8 <= result.length; i++) {
      if (!phrases.has(result.slice(i, i + 8).join(' '))) continue
      if (i >= countedUntil) start = i
      matched += i + 8 - Math.max(i, countedUntil)
      countedUntil = i + 8
      if (countedUntil - start > longest) {
        longest = countedUntil - start
        anchor = items[start]
      }
    }
    if (matched >= 32) {
      const { width, height } = translatedPage
      pages.push({ page: page.pageNum, box: [anchor.x / width, anchor.y / height, anchor.width / width, anchor.height / height] })
    }
    if (end >= 0) break
  }
  return pages
}
