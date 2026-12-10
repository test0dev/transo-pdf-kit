import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const assets = {}
let notices = await readFile(join(root, 'LICENSE'), 'utf8')
for (const [kind, dir] of Object.entries({ cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' })) {
  assets[kind] = {}
  for (const file of await readdir(join(root, dir))) {
    const data = await readFile(join(root, dir, file))
    if (file.startsWith('LICENSE')) notices += '\n' + data.toString()
    else assets[kind][file] = data.toString('base64')
  }
}
await mkdir('lib', { recursive: true })
await writeFile('lib/index.js', "export { name, inject, apply } from '../src/index.js'\n", 'utf8')
await build({ entryPoints: ['src/client.jsx'], outfile: 'lib/client.js', format: 'cjs', platform: 'browser',
  bundle: true, minify: true,
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'],
  target: 'es2024',
  loader: { '.css': 'text' },
  define: { PDF_ASSETS: JSON.stringify(assets), PDF_WORKER: JSON.stringify(await readFile(join(root, 'build/pdf.worker.min.mjs'), 'utf8')) },
  banner: { js: '/*!\n' + notices.replaceAll('*/', '* /') + '\n*/\nwindow.__ModuleLoader__.load({id:"@transo/transo-pdf-kit",factory:require=>{const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports;}});' } })
