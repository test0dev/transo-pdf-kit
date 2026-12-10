import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createExtractor, inspect, screenshots } from '../src/pdf.js'
import { LiteParse } from '@llamaindex/liteparse'
import { buildPdf } from '../src/build.js'
import { apply } from '../src/index.js'

test('build, identify a layout defect, revise, cite and render the revised second page', async () => {
  const source = '<style>@page{size:A4;margin:18mm}section{break-before:page}</style><h1>文献综述</h1><section><h2>Evidence</h2><p>Measured change was 12%.</p></section>'
  const draft = await buildPdf(source + '<h2>测量记录</h2><table style="width:1200px"><caption>原始读数</caption><tr><td><div style="width:5px;white-space:nowrap">Overflowing line</div></td></tr></table><img src="fig1.png" alt="结果图">')
  assert.ok(draft.warnings.some(w => w.issue === 'possible-horizontal-overflow' &&
    w.element === 'TABLE' && w.heading === '测量记录' && w.caption === '原始读数'))
  assert.ok(draft.warnings.some(w => w.element === 'DIV' && w.caption === '原始读数'))
  assert.ok(draft.warnings.some(w => w.issue === 'image-unavailable' && w.alt === '结果图'))
  const { pdf, warnings } = await buildPdf(source)
  assert.ok(!warnings.some(w => w.issue === 'possible-horizontal-overflow'))
  assert.equal((await inspect(pdf)).pageCount, 2)
  const extract = createExtractor()
  const args = { pages: [2], query: '12%' }
  const hit = await extract(pdf, args)
  assert.equal(hit[0].page, 2)
  const [normalized] = await extract(pdf, { pages: [2], query: 'Ｍｅａｓｕｒｅｄ   change' })
  assert.ok(normalized.items.some(item => item.text.includes('Measured change')))
  const [miss] = await extract(pdf, { pages: [2], query: 'unmatched' })
  assert.ok(miss.hasExtractedText && !miss.items.length)
  assert.ok(hit[0].items[0].width > 0)
  assert.equal(await extract(pdf, args), hit)
  const [shot] = await screenshots(pdf, [2], 96)
  assert.equal(shot.pageNum, 2)
  assert.ok(!shot.isSolidFill)
  await assert.rejects(() => screenshots(pdf, [3]), /existing page/)
  await assert.rejects(() => screenshots(pdf, [2], 500), /DPI/)
})

test('skill discovery, activation and private output cleanup', async () => {
  const hooks = {}, tools = {}, effects = []
  let provider
  const agent = { session: { requestHeader: () => null } }
  apply({ inject() {}, skills: { registerProvider: create => { provider = create() } },
    tools: { register: (tool, options) => { tools[tool.name] = { ...tool, ...options } } },
    on: (name, callback) => { hooks[name] = callback }, effect: create => effects.push(create()),
    workingDirectory: { ensure: () => '/workspace' },
    fs: { resolve: p => p, readBytes: () => Buffer.from('<h1>文献综述</h1>'), processPathFromHostPath: p => p },
  })
  const { candidates } = await provider.list()
  assert.equal(candidates[0].name, 'pdf')
  assert.match((await provider.get(candidates[0])).content, /pdf_render_pages/)
  assert.equal(tools.pdf_build.when({}), false)
  assert.equal(tools.pdf_build.when({ agent }), false)
  hooks['tools/result']({ name: 'skill', agent, arguments: { name: 'pdf' } }, { isError: false })
  assert.equal(tools.pdf_build.when({ agent }), true)
  const { file } = await tools.pdf_build.execute({ sourcePath: 'report.html' }, { agent, signal: new AbortController().signal })
  assert.equal((await readFile(file)).subarray(0,4).toString(), '%PDF')
  await hooks['agent/disposed']({ agent })
  await assert.rejects(() => readFile(file), { code: 'ENOENT' })
  for (const dispose of effects) await dispose()
})

test('the academic template repeats column headings and moves figures with their captions after a revision', async () => {
  const template = await readFile(new URL('../assets/pdf/templates/academic-report.html', import.meta.url), 'utf8')
  const rows = Array.from({ length: 46 }, (_, i) =>
    '<tr><th scope="row">Record ' + (i + 1) + '</th><td>Recorded observation</td><td>Source page</td></tr>').join('')
  const content = template.replace('〔证据列名〕', 'Evidence column').replace(/<tbody>.*?<\/tbody>/s, '<tbody>' + rows + '</tbody>')
    .replace(/<figure>.*?<\/figure>/s, '<figure><svg viewBox="0 0 600 180"><text x="20" y="80">Chart marker</text></svg><figcaption>Figure caption. 这张图用于检查分页后是否保留完整说明。长图注包含统计口径、样本来源和数据版本，最后标记 Caption end。</figcaption></figure>')
  const parser = new LiteParse({ quiet: true, ocrEnabled: false })
  const chartPages = []
  for (const extra of ['', '<p style="height:150mm">Additional observations</p>']) {
    const { pdf } = await buildPdf(content.replace('<figure>', extra + '<figure>'))
    const { pages } = await parser.parse(pdf)
    const chart = pages.find(p => p.text.includes('Chart marker'))
    assert.ok(chart?.text.includes('Figure caption') && chart.text.includes('Caption end'))
    chartPages.push(chart.pageNum)
    const tablePages = pages.filter(p => /Record \d+/.test(p.text))
    assert.ok(tablePages.length >= 2)
    assert.ok(tablePages.every(p => p.text.includes('Evidence column')))
    assert.ok(tablePages.at(-1).text.includes('Record 46'))
  }
  assert.ok(chartPages[1] > chartPages[0])
})
