import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const assets = new Map(['index.html','reader.css','reader.mjs','en.pdf','zh.pdf'].map(name => ['/'+name,new URL(name,import.meta.url)]))
assets.set('/', assets.get('/index.html'))
for (const name of ['pdf.mjs','pdf.worker.mjs']) assets.set('/'+name, new URL('../../node_modules/pdfjs-dist/build/'+name,import.meta.url))
const types = {html:'text/html',mjs:'text/javascript',css:'text/css',pdf:'application/pdf'}
const server=createServer(async (req,res) => {
  const file=assets.get(new URL(req.url,'http://localhost').pathname)
  if (!file) { res.writeHead(404).end(); return }
  try {
    const body=await readFile(file)
    res.writeHead(200,{'Content-Type':types[file.pathname.split('.').pop()]}).end(body)
  } catch { res.writeHead(500).end('Prototype asset missing') }
})
server.listen(Number(process.env.PORT || 4187),'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port))
