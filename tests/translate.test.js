import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { translate, translationAccount } from '../src/translate.js'

test('BabelDOC adapter collects both artifacts, keeps credentials private, and cancels the worker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pdf-cli-test-'))
  const previous = process.env.TRANSO_BABELDOC_PATH
  const cli = join(root, 'translator')
  const pdf = await PDFDocument.create()
  pdf.addPage()
  const bytes = await pdf.save()
  const opts = { key: 'fixture-secret', model: 'test', targetLang: 'zh', progress: () => {}, signal: new AbortController().signal }
  try {
    await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
if (args.join(' ').includes('fixture-secret') || !fs.readFileSync(value('--config'),'utf8').includes('fixture-secret')) process.exit(2)
if ((fs.statSync(value('--config')).mode & 0o077) !== 0) process.exit(3)
if (value('--openai-model') === 'wait') setTimeout(() => {}, 30000)
else {
  for (const kind of ['mono','dual']) fs.copyFileSync(value('--files'), value('--output')+'/source.zh.'+kind+'.pdf')
  console.log('100%')
}
`, { mode: 0o700 })
    process.env.TRANSO_BABELDOC_PATH = cli
    const result = await translate(bytes, opts)
    assert.deepEqual(Object.keys(result), ['mono', 'dual'])
    assert.equal((await PDFDocument.load(result.mono)).getPageCount(), 1)
    await assert.rejects(() => translate(bytes, { ...opts, model: 'wait', signal: AbortSignal.timeout(300) }), /timeout/i)
    assert.deepEqual(await readdir(root), ['translator'])
  } finally {
    if (previous === undefined) delete process.env.TRANSO_BABELDOC_PATH
    else process.env.TRANSO_BABELDOC_PATH = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('translation selects an available account model before a session model is set', async () => {
  const services = {
    credentials: { resolve: () => ({ value: 'fixture' }) },
    llm: { listModels: provider => provider === 'transo' ? [{ id: 'account-model' }] : [] },
  }
  const result = await translationAccount({ get: name => services[name] })
  assert.equal(result.model, process.env.TRANSO_PDF_MODEL || 'account-model')
})
