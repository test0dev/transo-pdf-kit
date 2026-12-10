import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PDFDocument } from 'pdf-lib'
import { originalPage } from '../src/repair-page.js'
import { createExtractor } from '../src/pdf.js'
import { mountPreviewTranslation } from '../src/preview-translation.js'

test('preview translation survives remount, shares work and invalidates a changed document', async t => {
  const home = await mkdtemp(join(tmpdir(), 'transo-preview-'))
  const previous = process.env.TRANSO_HOME
  process.env.TRANSO_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.TRANSO_HOME
    else process.env.TRANSO_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const source = { absolutePath: '/study/paper.pdf', version: 'v1' }
  const pdf = await PDFDocument.create()
  pdf.addPage()
  const data = await pdf.save()
  let route, dispose, starts = 0
  let finish
  const ctx = {
    effect: fn => { dispose = fn() }, connection: { fetch: { register: spec => { route = spec } } },
    agents: { get: () => undefined }, get: key => key === 'credentials'
      ? { resolve: () => ({ value: 'fixture' }) } : { currentSelection: () => ({ model: 'test' }) },
    typert: { lookups: { get: () => ({ resolve: sessionId => sessionId === 'ours' ? { sessionId } : undefined }) } },
    workspaceFiles: { stat: () => ({ ...source }), readBytes: () => ({ ...source, data }) },
    fs: { processPathFromHostPath: path => path },
  }
  const translate = async (bytes, { signal, progress, mode }) => {
    starts++
    assert.equal(mode, 'mono')
    progress('正在准备运行环境', 'prepareRuntime')
    await new Promise((resolve, reject) => {
      finish = resolve
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return { mono: bytes }
  }
  mountPreviewTranslation(ctx, translate)
  t.after(() => dispose())
  async function action(op, id, sessionId = 'ours') {
    const response = await route.fetch(new Request('http://localhost' + route.path, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, sessionId, path: source.absolutePath, id }) }))
    return response.json()
  }
  async function settled() {
    for (let n = 0; n < 100; n++) {
      const state = await action('inspect')
      if (state.state !== 'running') return state
      await delay(5)
    }
    assert.fail('Translation did not settle')
  }
  assert.ok((await action('start', undefined, 'missing')).error)
  assert.equal((await action('inspect')).state, 'idle')
  const [a, b] = await Promise.all([action('start'), action('start')])
  assert.equal(a.id, b.id)
  assert.equal(starts, 1)
  assert.equal((await action('inspect')).phase, 'prepareRuntime')
  await action('cancel', a.id)
  assert.equal((await settled()).state, 'idle')
  await action('start')
  finish()
  const ready = await settled()
  assert.equal(ready.state, 'complete')
  await dispose()
  mountPreviewTranslation(ctx, translate)
  assert.equal((await action('start')).pair, ready.pair)
  assert.equal(starts, 2)
  const manifest = JSON.parse(await readFile(ready.pair))
  assert.equal(manifest.original, source.absolutePath)
  await unlink(manifest.translation)
  assert.equal((await action('inspect')).state, 'idle')
  await action('start')
  finish()
  assert.equal((await settled()).pair, ready.pair)
  source.version = 'v2'
  assert.equal((await action('inspect')).state, 'idle')
})

test('legacy bilingual reader detects unchanged body text and retries without replacing a good cache', async t => {
  const home = await mkdtemp(join(tmpdir(), 'transo-coverage-test-'))
  const previous = process.env.TRANSO_HOME
  process.env.TRANSO_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.TRANSO_HOME
    else process.env.TRANSO_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const source = { absolutePath: '/study/paper.pdf', version: 'v1' }
  async function paper(lines) {
    const pdf = await PDFDocument.create()
    const page = pdf.addPage()
    lines.forEach((line, i) => page.drawText(line, { x: 20, y: 650 - 20 * i, size: 10 }))
    const references = pdf.addPage()
    references.drawText('References', { x: 20, y: 650 })
    references.drawText('The effects of light on the growth of plants in a controlled environment.', { x: 20, y: 620, size: 10 })
    return pdf.save()
  }
  const original = await paper(['A substantial proportion of the sample was available for comparison in the second year.',
    'The authors present the findings of this study together with the results from the first year.',
    'The methods and the limitations of this study are also discussed in the text.'])
  const good = await paper(['PET/CT'])
  const digest = data => createHash('sha256').update(data).digest('hex')
  const key = digest(JSON.stringify(['ours', source.absolutePath, source.version, 'zh', 1]))
  const folder = join(home, 'storages', 'transo-pdf-kit', key)
  await mkdir(folder, { recursive: true })
  const manifest = join(folder, 'paper.pdfpair')
  await writeFile(join(folder, digest(original) + '.pdf'), original)
  await writeFile(manifest, JSON.stringify({ version: 1, original: source.absolutePath, hashes: [digest(original), digest(original)] }))
  let route, dispose, calls = 0, fullTranslation = false
  mountPreviewTranslation({
    effect: fn => { dispose = fn() }, connection: { fetch: { register: spec => { route = spec } } },
    agents: { get: () => ({ options: { model: 'test' }, session: { requestHeader: () => ({}) } }) },
    get: () => ({ resolve: () => ({ value: 'fixture' }) }),
    typert: { lookups: { get: () => ({ resolve: () => ({ sessionId: 'ours' }) }) } },
    workspaceFiles: { stat: () => source, readBytes: () => ({ ...source, data: original }) },
    fs: { processPathFromHostPath: path => path },
  }, async (single, options) => {
    if (fullTranslation) return { mono: original }
    assert.equal((await PDFDocument.load(single)).getPageCount(), 1)
    assert.equal(options.fresh, true)
    calls++
    return { mono: calls === 1 ? single : await originalPage(good, 1) }
  })
  t.after(() => dispose())
  async function action(op, page) {
    const req = new Request('http://localhost' + route.path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, page, translationHash: digest(original), sessionId: 'ours', path: source.absolutePath }) })
    return (await route.fetch(req)).json()
  }
  async function retry() {
    assert.equal((await action('repair', 1)).state, 'running')
    for (let i = 0; i < 100; i++) {
      const state = await action('inspect')
      if (state.state !== 'running') return state
      await delay(5)
    }
    assert.fail('Translation did not settle')
  }
  const partial = await action('inspect')
  assert.equal(partial.state, 'partial')
  assert.deepEqual(partial.issues.map(issue => issue.page), [1])
  assert.ok(partial.issues[0].box.every(value => Number.isFinite(value) && value >= 0 && value <= 1))
  assert.equal((await action('repair', 2)).state, 'partial')
  assert.equal(calls, 0)
  assert.match((await retry()).error, /本页仍有英文段落/)
  assert.equal(JSON.parse(await readFile(manifest)).coverageVersion, undefined)
  assert.equal((await retry()).state, 'complete')
  const healthy = JSON.parse(await readFile(manifest))
  assert.equal(healthy.coverageVersion, 2)
  const delivered = await PDFDocument.load(await readFile(healthy.translation))
  assert.equal(delivered.getPageCount(), 2)
  const pages = await createExtractor()(await readFile(healthy.translation), { pages: [1, 2], format: 'markdown' })
  assert.match(pages[0].markdown, /PET\/CT/)
  assert.match(pages[1].markdown, /References/)
  delete healthy.coverageVersion
  await writeFile(manifest, JSON.stringify(healthy))
  assert.equal((await action('start')).state, 'complete')
  assert.equal(calls, 2)
  source.version = 'v2'
  fullTranslation = true
  assert.equal((await action('start')).state, 'running')
  let next
  for (let i = 0; i < 100; i++) {
    next = await action('inspect')
    if (next.state !== 'running') break
    await delay(5)
  }
  assert.equal(next.state, 'partial')
  const saved = JSON.parse(await readFile(next.pair))
  assert.deepEqual(saved.issues.map(issue => issue.page), [1])
  assert.equal(saved.page, 1)
})

test('selection translation uses the session model and bounded text without reading or translating the PDF', async t => {
  let route
  const ctx = {
    connection: { fetch: { register: spec => { route = spec } } }, effect: fn => t.after(fn()),
    agents: { get: () => ({ options: { model: 'fixture-model' } }) },
    get: name => name === 'credentials' ? { resolve: () => ({ value: 'fixture-token' }) } : undefined,
    typert: { lookups: { get: () => ({ resolve: sessionId => sessionId === 'valid' ? { sessionId } : undefined }) } },
    workspaceFiles: { stat: () => ({ absolutePath: '/example.pdf', version: '1' }) },
  }
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://llm.transo.dev/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer fixture-token')
    const body = JSON.parse(options.body)
    assert.equal(body.model, process.env.TRANSO_PDF_MODEL || 'fixture-model')
    sent.push(JSON.parse(body.messages[1].content))
    return Response.json({ choices: [{ message: { content: ' 平均值 ' } }] })
  })
  mountPreviewTranslation(ctx)
  async function lookup(values) {
    return route.fetch(new Request('http://localhost'+route.path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'lookup', sessionId: 'valid', path: '/example.pdf', text: 'mean', context: 'The mean was 3.', ...values }) }))
  }
  for (const input of [{ text: ' ' }, { text: 'x'.repeat(3001) }, { context: 'x'.repeat(601) }, { sessionId: 'other' }]) {
    assert.equal((await lookup(input)).status, 400)
  }
  assert.deepEqual(sent, [])
  assert.deepEqual(await (await lookup({})).json(), { definition: '平均值' })
  const text = 'The difference between paired observations was recorded. '.repeat(10).slice(0, 527).trimEnd() + '.'
  const passage = { text, context: 'In this study: ' + text + ' Measurements followed.' }
  assert.equal(passage.text.length, 528)
  assert.equal(passage.context.length, 566)
  assert.equal((await lookup(passage)).status, 200)
  assert.deepEqual(sent, [{ text: 'mean', context: 'The mean was 3.' }, passage])
})
