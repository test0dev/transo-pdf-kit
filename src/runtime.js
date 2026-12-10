import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { aborted, promisify } from 'node:util'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright-core'
import lock from '../assets/runtime/uv.json' with { type: 'json' }

const run = promisify(execFile)
const resources = fileURLToPath(new URL('../assets/runtime/', import.meta.url))
const uvDownloads = new Map()

async function downloadUv(binary, asset) {
  await mkdir(dirname(binary), { recursive: true })
  const stage = await mkdtemp(join(dirname(binary), 'download-'))
  try {
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw Error('HTTP ' + response.status)
    const wheel = new Uint8Array(await response.arrayBuffer())
    if (createHash('sha256').update(wheel).digest('hex') !== asset.sha256) throw Error('下载校验失败')
    const entry = 'uv-' + lock.version + '.data/scripts/' + (process.platform === 'win32' ? 'uv.exe' : 'uv')
    const bytes = unzipSync(wheel, { filter: file => file.name === entry })[entry]
    if (!bytes) throw Error('运行组件不完整')
    const staged = join(stage, 'uv')
    await writeFile(staged, bytes, { mode: 0o755 })
    try { await rename(staged, binary) }
    catch (error) { if (!existsSync(binary)) throw error }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

// Python and uv cannot open a path inside an Electron ASAR archive.
export async function nativeResource(path) {
  if (!/\.asar[\\/]/i.test(path)) return path
  const bytes = await readFile(path)
  const lockBytes = path.startsWith(resources) ? await readFile(path + '.lock') : null
  const hash = createHash('sha256').update(bytes).update(lockBytes || '').digest('hex')
  const root = join(process.env.TRANSO_HOME || join(homedir(), '.transo'), 'storages', 'transo-pdf-kit', 'runtime', 'resources')
  const folder = join(root, hash)
  const name = basename(path)
  if (!existsSync(folder)) {
    await mkdir(root, { recursive: true })
    const stage = await mkdtemp(join(root, 'stage-'))
    try {
      await writeFile(join(stage, name), bytes)
      if (lockBytes) await writeFile(join(stage, name + '.lock'), lockBytes)
      try { await rename(stage, folder) }
      catch (error) { if (!existsSync(folder)) throw error }
    } finally { await rm(stage, { recursive: true, force: true }) }
  }
  return join(folder, name)
}

export async function managedPython(kind, signal, progress) {
  if (!['translate', 'scripts'].includes(kind)) throw Error('Unknown PDF runtime')
  signal?.throwIfAborted()
  const platform = process.platform + '-' + process.arch
  const asset = lock.platforms[platform]
  if (!asset) throw Error('当前平台尚无 PDF 运行组件：' + platform)
  const root = join(process.env.TRANSO_HOME || join(homedir(), '.transo'), 'storages', 'transo-pdf-kit', 'runtime')
  const binary = join(root, 'uv-' + lock.version, platform, process.platform === 'win32' ? 'uv.exe' : 'uv')
  try {
    progress?.('正在检查本机组件', 'checkRuntime')
    if (!existsSync(binary)) {
      progress?.('正在下载运行组件', 'downloadRuntime')
      if (!uvDownloads.has(binary)) uvDownloads.set(binary, downloadUv(binary, asset).finally(() => uvDownloads.delete(binary)))
      const download = uvDownloads.get(binary)
      // One cancelled document stops waiting without interrupting other users of this download.
      if (signal) await Promise.race([download, aborted(signal, download)])
      else await download
    }
    signal?.throwIfAborted()
    const script = await nativeResource(join(resources, kind + '.py'))
    progress?.('正在准备运行环境', 'prepareRuntime')
    const preparation = run(binary, ['run', '--no-config', '--managed-python', '--frozen', '--script', script], {
      cwd: root, signal, windowsHide: true, timeout: 900_000, maxBuffer: 8 * 1024 ** 2,
      env: { ...process.env, UV_CACHE_DIR: join(root, 'cache'), UV_PYTHON_INSTALL_DIR: join(root, 'python'),
        UV_PYTHON_BIN_DIR: join(root, 'bin'), UV_PYTHON_INSTALL_REGISTRY: '0', UV_CONCURRENT_DOWNLOADS: '4', UV_HTTP_TIMEOUT: '120', UV_PYTHON_DOWNLOADS: 'automatic', UV_DEFAULT_INDEX: 'https://pypi.org/simple' }
    })
    preparation.child.stderr.on('data', chunk => {
      if (/Downloading /i.test(chunk.toString())) progress?.('正在下载所需组件', 'downloadRuntime')
      else if (/Installing |Installed /i.test(chunk.toString())) progress?.('正在安装组件', 'installRuntime')
    })
    const { stdout } = await preparation
    return stdout.trim()
  } catch (error) {
    signal?.throwIfAborted()
    throw Error('PDF 运行组件准备失败，请检查网络连接和可用磁盘空间后重试。', { cause: error })
  }
}

export async function launchPrintBrowser(signal, progress) {
  const options = { chromiumSandbox: true }
  if (process.env.TRANSO_CHROMIUM_PATH) return chromium.launch({ ...options, executablePath: process.env.TRANSO_CHROMIUM_PATH })
  // Prefer the pinned standalone browser. Existing Chrome also works offline.
  try { return await chromium.launch(options) }
  catch (error) { if (!error.message.includes("Executable doesn't exist")) throw error }
  try { return await chromium.launch({ ...options, channel: 'chrome' }) }
  catch {
    progress?.('正在下载 PDF 打印组件', 'downloadRuntime')
    const cli = join(dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json'))), 'cli.js')
    try {
      await run(process.execPath, [cli, 'install', '--only-shell', 'chromium'], {
        signal, windowsHide: true, timeout: 600_000, maxBuffer: 8 * 1024 ** 2, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      })
    } catch (error) {
      signal?.throwIfAborted()
      throw Error('PDF 打印组件下载失败，请检查网络和磁盘空间后重试。', { cause: error })
    }
    progress?.('打印组件已就绪，正在生成 PDF', 'printing')
    return chromium.launch(options)
  }
}
