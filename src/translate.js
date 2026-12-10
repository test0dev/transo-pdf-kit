import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { managedPython, nativeResource } from './runtime.js'
import { PDFDocument } from 'pdf-lib'

export async function translationAccount(ctx, agent) {
  const key = (await ctx.get('credentials')?.resolve('TRANSO_LLM_KEY'))?.value ?? process.env.TRANSO_LLM_KEY
  const model = process.env.TRANSO_PDF_MODEL || agent?.session?.requestHeader()?.config?.model ||
    agent?.options?.model || ctx.get('agentDefaultModel')?.currentSelection()?.model
  if (!key) throw Error('请先登录 Transo 账号。')
  if (model) return { key, model }
  const catalog = await ctx.get('llm')?.listModels?.('transo')
  const available = catalog?.find(entry => entry.id === 'deepseek-flash') ?? catalog?.[0]
  if (!available) throw Error('Transo 账号暂无可用翻译模型，请刷新账号后重试。')
  return { key, model: available.id }
}

async function babelCommand(signal, progress) {
  const cli = process.env.TRANSO_BABELDOC_PATH
  const runner = fileURLToPath(new URL('./babeldoc_runner.py', import.meta.url))
  if (!cli) {
    return [await managedPython('translate', signal, progress), await nativeResource(runner)]
  }
  if (!existsSync(cli)) return [cli]
  const windows = process.platform === 'win32'
  const binary = windows ? 'babeldoc.exe' : 'babeldoc'
  const entry = await realpath(cli)
  // Only substitute the standard virtualenv launcher. Explicit custom wrappers
  // may prepare their own environment and must still run as supplied.
  const bin = dirname(entry)
  const python = join(bin, windows ? 'python.exe' : 'python')
  if (!existsSync(join(bin, '..', 'pyvenv.cfg')) || basename(entry) !== binary ||
      !existsSync(python)) return [cli]
  if (!windows && !(await readFile(entry, 'utf8')).includes('from babeldoc.main import cli')) return [cli]
  return [python, await nativeResource(runner)]
}

/** Keep credentials out of process arguments, job output and delivered files. */
export async function translate(bytes, { key, model, targetLang, signal, progress, mode = 'both', fresh = false }) {
  if (!key || !model) throw Error('Translation requires TRANSO_LLM_KEY and a Transo model')
  if (!/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(targetLang)) throw Error('Invalid target language code')
  const [executable, ...prefix] = await babelCommand(signal, progress)
  progress('正在启动翻译引擎', 'startEngine')
  const work = await mkdtemp(join(tmpdir(), 'transo-babel-'))
  const config = join(work, 'provider.toml')
  try {
    await writeFile(join(work, 'source.pdf'), bytes)
    await writeFile(config, '[babeldoc]\nopenai-api-key = ' + JSON.stringify(key) + '\n', { mode: 0o600 })
    const args = [...prefix, '--config', config, '--openai', '--openai-base-url', 'https://llm.transo.dev/v1',
      '--openai-model', model, '--lang-out', targetLang, '--output', work, '--files', join(work, 'source.pdf')]
    if (fresh) args.push('--ignore-cache')
    if (mode === 'mono') args.push('--no-dual')
    if (mode === 'dual') args.push('--no-mono')
    await new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const grouped = process.platform !== 'win32'
      const proc = spawn(executable, args, {
        cwd: work, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      // BabelDOC may launch Python workers; cancelling the CLI alone leaves them running.
      const cancel = () => {
        if (!proc.pid) return
        if (grouped) {
          try { process.kill(-proc.pid, 'SIGKILL') }
          catch (error) { if (error.code !== 'ESRCH') proc.kill() }
        } else {
          const killer = spawn('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
          killer.on('error', () => proc.kill())
        }
      }
      signal.addEventListener('abort', cancel, { once: true })
      let failure
      proc.once('error', error => { failure = error })
      const update = chunk => {
        const line = chunk.toString()
        const percent = line.match(/\b(100|\d{1,2})%/)
        if (line.includes('assets.assets:download')) progress('正在准备版面资源', 'prepareAssets')
        else if (line.includes('Loading ONNX')) progress('正在加载版面模型', 'loadLayout')
        else if (line.includes('Save PDF')) progress('正在保存译文', 'saveTranslation')
        else if (percent) progress('BabelDOC ' + percent[0], 'running')
      }
      proc.stdout.on('data', update)
      proc.stderr.on('data', update)
      proc.once('close', code => {
        signal.removeEventListener('abort', cancel)
        if (signal.aborted) reject(signal.reason)
        else if (failure || code !== 0) reject(Error(failure?.code === 'ENOENT' ? '无法启动翻译组件，请重试' : 'BabelDOC failed (exit ' + code + '). Check model, account and local assets.'))
        else resolve()
      })
    })
    const files = {}
    const names = await readdir(work)
    for (const kind of mode === 'both' ? ['mono', 'dual'] : [mode]) {
      const file = names.find(n => n.endsWith('.' + kind + '.pdf'))
      if (!file) throw Error('BabelDOC did not produce the requested ' + kind + ' PDF')
      files[kind] = await readFile(join(work, file))
      await PDFDocument.load(files[kind])
    }
    return files
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
