import { PDFDocument, PDFName } from 'pdf-lib'

export async function originalPage(bytes, page) {
  const source = await PDFDocument.load(bytes)
  if (!Number.isInteger(page) || page < 1 || page > source.getPageCount()) throw Error('页码无效。')
  const single = await PDFDocument.create()
  const [copy] = await single.copyPages(source, [page - 1])
  single.addPage(copy)
  return single.save()
}

// Keep page references and their annotations intact so bookmarks and links
// from other pages still point at the same page after replacing its text.
export async function replacePage(bytes, page, replacement) {
  const doc = await PDFDocument.load(bytes)
  const patch = await PDFDocument.load(replacement)
  if (patch.getPageCount() !== 1) throw Error('单页译文的页数异常。')
  const current = doc.getPage(page - 1)
  const newer = patch.getPage(0)
  for (const getBox of ['getMediaBox', 'getCropBox']) {
    const from = current[getBox](), to = newer[getBox]()
    if (Object.keys(from).some(key => Math.abs(from[key] - to[key]) > 0.1)) throw Error('单页译文的尺寸发生变化。')
  }
  if (current.getRotation().angle !== newer.getRotation().angle) throw Error('单页译文的方向发生变化。')
  const [copy] = await doc.copyPages(patch, [0])
  for (const name of ['Contents', 'Resources', 'Group']) {
    const key = PDFName.of(name)
    const value = copy.node.get(key)
    if (value) current.node.set(key, value)
    else current.node.delete(key)
  }
  return doc.save()
}
