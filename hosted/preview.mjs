import http from 'node:http'
import worker from '../dist/server/index.js'

const origin = 'http://127.0.0.1:4174'
http.createServer(async (req, res) => {
  try {
    const response = await worker.fetch(new Request(new URL(req.url, origin), { method: req.method }))
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(new Uint8Array(await response.arrayBuffer()))
  } catch {
    res.writeHead(500).end()
  }
}).listen(4174, '127.0.0.1', () => console.log('Local: ' + origin))
