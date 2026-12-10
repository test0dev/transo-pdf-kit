import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { PDFDocument } from 'pdf-lib'
import { createExtractor } from '../src/pdf.js'

async function fixture(text) {
  const doc = await PDFDocument.create()
  doc.addPage().drawText('Title page')
  doc.addPage().drawText(text, { x: 70, y: 500 })
  return Buffer.from(await doc.save())
}

async function withPlugin(run) {
  const browser = await chromium.launch({ chromiumSandbox: true, ...(process.env.TRANSO_CHROMIUM_PATH ?
    { executablePath: process.env.TRANSO_CHROMIUM_PATH } : { channel: 'chrome' }) })
  try {
    const tab = await browser.newPage({ viewport: { width: 1024, height: 500 } })
    await tab.route('http://localhost:30500/**', route => route.fulfill({ contentType: 'text/html',
      body: '<div id="root" style="height:460px"></div>' }))
    await tab.goto('http://localhost:30500/')
    await tab.addScriptTag({ path: 'node_modules/react/umd/react.production.min.js' })
    await tab.addScriptTag({ path: 'node_modules/react-dom/umd/react-dom.production.min.js' })
    await tab.evaluate(() => { window.__ModuleLoader__ = { load: row => { window.plugin = row.factory(() => window.React) } } })
    await tab.addScriptTag({ path: 'lib/client.js' })
    await run(tab)
  } finally { await browser.close() }
}

test('reader opens a cited second page and paints both PDFs and its text box', async () => {
  const original = await fixture('Measured change')
  const translation = await fixture('Variation mesuree')
  const [page] = await createExtractor()(original, { pages: [2], query: 'Measured change' })
  const { x, y, width, height } = page.items[0]
  const manifest = { version: 1, original: 'original.pdf', translation: 'translation.pdf', page: 2,
    hashes: [original, translation].map(b => createHash('sha256').update(b).digest('hex')),
    quote: 'Measured change', boxes: [[x/page.width, y/page.height, width/page.width, height/page.height]] }
  await withPlugin(async tab => {
    await tab.evaluate(({ manifest, sources }) => {
      let view, slot, labels
      window.plugin.apply({ inject() {},
        locale: { register: (_, values) => { labels = values.en }, bind: () => key => labels[key] },
        documentPreviews: { register() {} }, effect: fn => fn(),
        slots: { inject: (_, fn) => fn(), register: (spec, body) => {
          if (spec.name === 'sidebar.right.tab.document') { slot = spec; view = body }
        } },
        get remote() {
          if (!window.plugin.inject.includes('remote')) throw Error('cannot get property "remote" without inject')
          return { workspaceFiles: { readBytes: async (_, path) => ({ ok: true,
            value: { data: Uint8Array.from(atob(sources[path]), c => c.charCodeAt(0)), eof: true } }) } }
        },
      })
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(view, {
        ...slot.inject(), content: { kind: 'bytes', data: new TextEncoder().encode(JSON.stringify(manifest)) },
        resourceAddress: 'dsh-resource://file/session/test/paper.pdfpair', t: key => labels[key],
      }))
    }, { manifest, sources: { 'original.pdf': original.toString('base64'), 'translation.pdf': translation.toString('base64') } })
    await tab.waitForFunction(() => {
      if (document.querySelector('[role="status"]')?.textContent.startsWith('Error:')) return true
      const canvases = [...document.querySelectorAll('[data-page="2"] canvas')]
      return canvases.length === 2 && canvases.every(c =>
        c.width > 500 && c.getContext('2d').getImageData(0, 0, 1, 1).data[3] === 255)
    })
    assert.deepEqual(await tab.getByRole('status').allTextContents(), [])
    const box = await tab.locator('[data-page="2"] mark').boundingBox()
    assert.ok(box && box.width > 20 && box.height > 1 && box.y >= 0 && box.y < 500)
    const button = name => tab.getByRole('button', { name, exact: true })
    const page = tab.getByRole('textbox', { name: 'Page' })
    assert.equal(await page.inputValue(), '2')
    await tab.setViewportSize({ width: 360, height: 500 })
    await tab.waitForFunction(() => document.querySelector('.transo-reader').dataset.mode === 'original')
    await button('Translation').click()
    const translatedText = tab.locator('[data-page="2"] .transo-reader-text span', { hasText: 'Variation mesuree' })
    await translatedText.waitFor()
    assert.equal(await translatedText.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      return selection.toString()
    }), 'Variation mesuree')
    let lookups = 0
    await tab.route('**/api/pdfKit.translation', async route => {
      const input = route.request().postDataJSON()
      assert.deepEqual(input, { op: 'lookup', sessionId: 'test', path: 'original.pdf',
        text: 'Variation mesuree', context: 'Variation mesuree' })
      lookups++
      await route.fulfill(lookups === 1 ? { status: 400, json: { error: 'Try later' } } : { json: { definition: '测得的变化' } })
    })
    const lookup = button('Translate selection')
    await lookup.waitFor()
    assert.equal(lookups, 0)
    await lookup.click()
    await tab.getByText('Try later', { exact: true }).waitFor()
    await button('Retry').click()
    await tab.getByText('测得的变化', { exact: true }).waitFor()
    await tab.keyboard.press('Escape')
    await tab.locator('.transo-word-lookup').waitFor({ state: 'detached' })
    assert.equal(lookups, 2)
    assert.equal(await page.inputValue(), '2')
    const paper = tab.locator('[data-page="2"] canvas')
    const fitted = (await paper.boundingBox()).width
    // Hold the next PDF.js animation frame so the intermediate zoom state is observable.
    const retained = await paper.evaluate(async canvas => {
      const before = canvas.toDataURL()
      const requestFrame = window.requestAnimationFrame
      const queued = []
      const waiting = Promise.withResolvers()
      window.requestAnimationFrame = callback => {
        queued.push(callback)
        waiting.resolve()
        return -queued.length
      }
      let timeout
      try {
        const zoom = document.querySelector('.transo-reader-controls select')
        zoom.value = '1.5'
        zoom.dispatchEvent(new Event('change', { bubbles: true }))
        await Promise.race([waiting.promise, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error('PDF render did not request a frame')), 5000)
        })])
        return canvas.toDataURL() === before && getComputedStyle(canvas).visibility === 'visible'
      } finally {
        clearTimeout(timeout)
        window.requestAnimationFrame = requestFrame
        queued.forEach(callback => requestFrame.call(window, callback))
      }
    })
    assert.equal(retained, true)
    assert.ok((await paper.boundingBox()).width > fitted * 1.4)
    assert.equal(await tab.locator('.transo-reader').evaluate(el => el.scrollWidth <= el.clientWidth), true)
    assert.equal(await page.inputValue(), '2')
    await button('Previous page').click()
    assert.equal(await page.inputValue(), '1')
    await page.fill('2')
    await page.press('Enter')
    assert.equal(await page.inputValue(), '2')
    await button('Previous page').click()
    await button('Show citation · p. 2').press('Enter')
    await tab.waitForFunction(() => document.activeElement?.tagName === 'MARK')
    assert.equal(await page.inputValue(), '2')
    assert.equal(await tab.locator('.transo-reader-citation q').innerText(), 'Measured change')
  })
})

test('the document owns translation progress, cancellation, retry and reader navigation', async () => {
  await withPlugin(async tab => {
    let state = 'idle', phase = 'downloadRuntime'
    const calls = []
    const path = '/workspace/Study "A" 终稿.PDF'
    await tab.route('**/api/pdfKit.translation', async route => {
      const input = route.request().postDataJSON()
      assert.equal(input.sessionId, 'paper-session')
      assert.equal(input.path, path)
      calls.push(input.op)
      if (input.op === 'start') state = 'running'
      if (input.op === 'cancel') { assert.equal(input.id, 'task'); state = 'idle' }
      await route.fulfill({ json: { state, id: 'task', phase, progress: phase === 'running' ? 'BabelDOC 32%' : '正在下载运行组件', error: state === 'failed' ? 'Offline' : undefined,
        pair: '/private/cache/结果 #1.pdfpair' } })
    })
    await tab.evaluate(() => {
      const root = ReactDOM.createRoot(document.getElementById('root'))
      let labels
      window.opened = []
      window.plugin.apply({ inject() {},
        effect: fn => fn(), documentPreviews: { register() {} },
        locale: { register: (_, values) => { labels = values.zh }, bind: () => key => labels[key] },
        sidebarRight: { mounted: { getSnapshot: () => 'paper-session' }, openResource: address => opened.push(address) },
        slots: { inject: (_, fn) => fn(), register: (spec, Action) => {
          if (spec.name.endsWith('.actions')) window.preview = absolutePath => root.render(React.createElement(Action,
            { absolutePath, ...spec.inject('paper-session'), t: key => labels[key] }))
        } },
      })
      preview('/workspace/result.pdfpair')
    })
    assert.equal(await tab.getByRole('button').count(), 0)
    await tab.evaluate(path => preview(path), path)
    const button = name => tab.getByRole('button', { name })
    await button('翻译并对照阅读').press('Enter')
    await button('正在下载翻译组件').waitFor()
    phase = 'running'
    await button('正在翻译 32%').evaluate(el => el.click())
    await button('取消').click()
    await button('翻译并对照阅读').click()
    await button('正在翻译 32%').waitFor()
    state = 'failed'
    await tab.getByText('Offline', { exact: true }).waitFor()
    await button('重试翻译').click()
    await button('正在翻译 32%').waitFor()
    await tab.evaluate(() => preview('other.txt'))
    state = 'complete'
    await tab.evaluate(path => preview(path), path)
    await button('打开双语对照').waitFor()
    assert.deepEqual(await tab.evaluate(() => opened), [])
    await button('打开双语对照').click()
    await tab.waitForFunction(() => opened.length > 0)
    assert.equal(decodeURIComponent(await tab.evaluate(() => opened[0])),
      'dsh-resource://file/session/paper-session//private/cache/结果 #1.pdfpair')
    assert.equal(calls.filter(op => op === 'start').length, 3)
  })
})

test('partial translation opens at the passage and refreshes the repaired page in place', async () => {
  const original = await fixture('Original paragraph')
  const translation = await fixture('Original paragraph')
  const updated = await fixture('Updated translation')
  const sources = { 'original.pdf': original, 'old.pdf': translation, 'new.pdf': updated }
  const pageNumber = 2
  const issues = [{ page: pageNumber, box: [.1, .395, .22, .018] }]
  const pair = '/storages/transo-pdf-kit/' + 'c'.repeat(64) + '/study.pdfpair'
  const hash = data => createHash('sha256').update(data).digest('hex')
  const manifest = { version: 1, original: 'original.pdf', translation: 'old.pdf', page: 1, boxes: [],
    hashes: [hash(original), hash(translation)] }
  await withPlugin(async tab => {
    let repaired = false, calls = 0
    const errors = []
    tab.on('pageerror', error => errors.push(error.message))
    tab.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await tab.route('**/api/pdfKit.translation', async route => {
      const input = route.request().postDataJSON()
      if (input.op === 'repair') {
        assert.equal(input.page, pageNumber)
        assert.equal(input.translationHash, hash(translation))
        calls++
        repaired = true
        await route.fulfill({ json: { state: 'running', page: pageNumber } })
      } else {
        await route.fulfill({ json: { state: repaired ? 'complete' : 'partial', pair,
          hashes: [hash(original), hash(repaired ? updated : translation)], issues: repaired ? [] : issues,
          translation: repaired ? 'new.pdf' : 'old.pdf' } })
      }
    })
    await tab.evaluate(({ pair, manifest, encoded }) => {
      document.title = '双语 PDF'
      const root = ReactDOM.createRoot(document.getElementById('root'))
      let labels, Action, Reader, props
      const resources = { readBytes: async (_, path) => ({ ok: true, value: {
        data: Uint8Array.from(atob(encoded[path]), char => char.charCodeAt(0)), eof: true } }) }
      window.plugin.apply({ inject() {}, effect: fn => fn(), documentPreviews: { register() {} },
        locale: { register: (_, entries) => { labels = entries.zh }, bind: () => key => labels[key] },
        remote: { workspaceFiles: resources },
        sidebarRight: { mounted: { getSnapshot: () => 'paper' }, openResource: address => {
          root.render(React.createElement(Reader, { ...props, t: key => labels[key],
            content: { kind: 'bytes', data: new TextEncoder().encode(JSON.stringify(manifest)) }, resourceAddress: address }))
        } },
        slots: { inject: (_, fn) => fn(), register: (slot, component) => {
          if (slot.name.endsWith('.actions')) Action = [component, slot.inject('paper')]
          else { Reader = component; props = slot.inject() }
        } },
      })
      root.render(React.createElement(Action[0], { ...Action[1], t: key => labels[key], absolutePath: 'original.pdf' }))
    }, { pair, manifest, encoded: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.toString('base64')])) })
    await tab.getByRole('button', { name: /页疑似漏译/ }).click()
    await tab.getByText('部分段落仍为英文', { exact: false }).waitFor()
    const marker = tab.getByRole('button', { name: '重译本页 · ' + pageNumber })
    await tab.getByRole('button', { name: /定位段落/ }).click()
    assert.equal(await marker.evaluate(el => document.activeElement === el), true)
    assert.equal(await tab.getByRole('textbox', { name: '页码' }).inputValue(), String(pageNumber))
    await tab.setViewportSize({ width: 360, height: 500 })
    await tab.getByRole('button', { name: /定位段落/ }).click()
    assert.equal(await tab.locator('.transo-reader').evaluate(el => el.scrollWidth <= el.clientWidth), true)
    await marker.press('Enter')
    await tab.getByText('正在重译第 2 页…', { exact: true }).first().waitFor()
    await tab.getByText('第 2 页译文已更新').waitFor()
    await tab.locator('.transo-reader-text span', { hasText: 'Updated translation' }).first().waitFor()
    assert.equal(await marker.count(), 0)
    assert.equal(await tab.locator('.transo-reader-scroll').evaluate(el => document.activeElement === el), true)
    assert.equal(await tab.getByRole('textbox', { name: '页码' }).inputValue(), String(pageNumber))
    assert.equal(calls, 1)
    assert.deepEqual(errors, [])
  })
})

test('ordinary PDF lookup uses only the active preview, preserves context and discards a superseded request', async () => {
  await withPlugin(async tab => {
    const requests = []
    let finishFirst
    await tab.route('**/api/pdfKit.translation', async route => {
      const input = route.request().postDataJSON()
      if (input.op === 'inspect') return route.fulfill({ json: { state: 'idle' } })
      requests.push(input)
      if (requests.length === 1) await new Promise(resolve => { finishFirst = resolve })
      await route.fulfill({ json: { definition: input.text === '平均温差' ? 'mean temperature difference' : input.text === 'paired sites' ? '样地' : '译文片段 ' + (requests.length - 2) } })
    })
    await tab.evaluate(() => {
      const root = document.getElementById('root')
      root.innerHTML = '<section data-textpreview-url="test"><header></header><div data-pdf-text><span>The paired sites were cooler.</span><br><span>平均温差为三度。</span></div></section><div data-pdf-text><span>Unrelated preview</span></div>'
      let labels
      window.plugin.apply({ inject() {},
        effect: fn => fn(), locale: { register: (_, v) => { labels = v.zh } }, documentPreviews: { register() {} },
        slots: { inject: (_, fn) => fn(), register: (spec, Action) => {
          if (spec.name.endsWith('.actions')) ReactDOM.createRoot(root.querySelector('header')).render(
            React.createElement(Action, { absolutePath: '/paper.pdf', scope: 'test', t: key => labels[key] }))
        } },
      })
    })
    const trigger = tab.getByRole('button', { name: '翻译选中文本', exact: true })
    await tab.getByRole('button', { name: '翻译并对照阅读', exact: true }).waitFor()
    async function select(part) {
      const span = tab.locator('[data-pdf-text] span').filter({ hasText: part })
      await span.evaluate((el, part) => {
        const index = el.textContent.indexOf(part)
        const range = document.createRange()
        range.setStart(el.firstChild, index)
        range.setEnd(el.firstChild, index + part.length)
        const selection = getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      }, part)
    }
    await select('Unrelated')
    await tab.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.equal(await trigger.count(), 0)
    await select('paired sites')
    await trigger.click()
    await tab.getByText('正在翻译选区…').waitFor()
    await select('平均温差')
    await trigger.click()
    await tab.getByText('mean temperature difference').waitFor()
    finishFirst()
    assert.deepEqual(requests.map(r => [r.text, r.context]), [
      ['paired sites', 'The paired sites were cooler.'], ['平均温差', '平均温差为三度。'],
    ])
    await tab.getByRole('button', { name: '关闭译文' }).click()
    await tab.locator('.transo-word-lookup').waitFor({ state: 'detached' })
    const passage = await tab.evaluate(() => {
      const first = document.querySelector('[data-pdf-text]')
      first.innerHTML = '<span></span><br><span></span>'
      first.firstChild.textContent = 'We observed a difference between the paired sites. '.repeat(42).trim()
      first.lastChild.textContent = 'The estimate remained stable across all measured conditions. '.repeat(30).trim()
      const next = document.createElement('div')
      next.dataset.pdfText = ''
      next.textContent = 'The final page describes the limitations.'
      first.after(next)
      const range = document.createRange()
      range.setStart(first.firstChild.firstChild, 0)
      range.setEnd(next.firstChild, next.textContent.length)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      return first.firstChild.textContent + '\n' + first.lastChild.textContent + '\n\n' + next.textContent
    })
    await trigger.click()
    await tab.getByRole('status').filter({ hasText: '译文片段 2' }).waitFor()
    const parts = requests.slice(2)
    assert.equal(parts.length, 2)
    assert.ok(parts.every(part => part.text.length <= 3000 && part.context === ''))
    assert.equal(parts.map(part => part.text).join(''), passage)
    assert.equal(await tab.locator('.transo-word-lookup p').textContent(), '译文片段 1\n\n译文片段 2')

  })
})

test('Word preview saves the displayed bytes, reports fonts and opens a selectable PDF after reconversion', async () => {
  const versions = [await fixture('First revision'), await fixture('Reconverted revision')]
  await withPlugin(async tab => {
    tab.setDefaultTimeout(6000)
    let calls = 0, release
    const resumed = new Promise(resolve => { release = resolve })
    await tab.route('**/api/pdfKit.wordPreview', async route => {
      const index = calls++
      const request = route.request().postDataJSON()
      assert.equal(request.refresh, index > 0)
      if (index === 1) await resumed
      await route.fulfill({ json: { name: 'sample.pdf', path: '/cache/' + index + '/sample.pdf',
        version: 'v1', missingFonts: index ? [] : ['Sample Missing'] } })
    })
    await tab.evaluate(sources => {
      let word, labels
      const ctx = { effect: fn => fn(), inject: (_, fn) => fn(ctx),
        locale: { register: (_, value) => { labels = value.zh }, bind: () => k => labels[k] }, documentPreviews: { register() {} },
        slots: { inject: (_, fn) => fn(), register: (slot, View) => {
          if (slot.key?.endsWith('/word')) word = { View, props: slot.inject('session') }
        } }, sidebarRight: { mounted: { getSnapshot: () => 'session' }, openResource: path => { window.opened = path } },
        remote: { workspaceFiles: { stat: async () => ({ ok: true, value: { version: window.changed ? 'v2' : 'v1' } }), readBytes: async (_, path) => ({ ok: true, value: { eof: true,
          data: Uint8Array.from(atob(sources[path.split('/')[2]]), c => c.charCodeAt(0)) } }) } },
        fileActions: { canSaveAs: true, save: async (source, mode) => {
          if (mode !== 'saveAs' || source.name !== 'sample.pdf') throw Error('Incorrect native export')
          const blob = await source.read()
          window.saved = await blob.arrayBuffer().then(bytes => [...new Uint8Array(bytes)])
          return window.cancelSave ? { status: 'cancelled' } : { status: 'saved', path: '/Downloads/sample.pdf' }
        } },
      }
      window.plugin.apply(ctx)
      const container = ReactDOM.createRoot(document.getElementById('root'))
      function show(revision) {
        container.render(React.createElement(word.View, { ...word.props, t: k => labels[k],
          resourceAddress: 'dsh-resource://file/session/session/sample.docx', content: {
            kind: 'renderer', revision, loaded() {}, failed() {}, reload: () => show(revision + 1),
          } }))
      }
      show(1)
    }, versions.map(version => version.toString('base64')))
    const save = tab.getByRole('button', { name: '保存为 PDF' })
    const open = tab.getByRole('button', { name: '打开 PDF', exact: true })
    await tab.getByText('缺少 1 种字体').click()
    await tab.getByText('Sample Missing', { exact: true }).waitFor()
    await tab.evaluate(() => { window.cancelSave = true })
    await save.click()
    await tab.waitForFunction(() => window.saved?.length)
    assert.equal(await open.count(), 0)
    assert.deepEqual(Buffer.from(await tab.evaluate(() => window.saved)), versions[0])
    await tab.getByRole('button', { name: '重新转换' }).click()
    await tab.getByText('正在生成 PDF 预览…').waitFor()
    assert.equal(await save.count(), 0)
    release()
    await save.waitFor()
    assert.equal(await tab.getByText('缺少 1 种字体').count(), 0)
    await tab.getByText('Reconverted revision', { exact: true }).first().waitFor({ state: 'attached' })
    await tab.evaluate(() => { window.cancelSave = false })
    await save.click()
    await open.click()
    assert.equal(await tab.evaluate(() => window.opened), 'dsh-resource://file/session/session//cache/1/sample.pdf')
    assert.deepEqual(Buffer.from(await tab.evaluate(() => window.saved)), versions[1])
    await tab.evaluate(() => { window.changed = true; window.saved = null })
    await save.click()
    await tab.getByText('原文已变更，请重新转换后保存。').waitFor()
    assert.equal(await tab.evaluate(() => window.saved), null)
    assert.equal(calls, 2)
  })
})
