import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../dist/server/index.js'

function request(path, method = 'GET') {
  return app.fetch(new Request('https://example.test' + path, {
    method, headers: { authorization: 'private', cookie: 'session=private' },
  }))
}

test('hosted page is a self contained read-only build', async () => {
  const res = await request('/')
  assert.equal(res.status, 200)
  const page = await res.text()
  assert.match(page, /GBP Homebase/)
  assert.match(page, /This hosted app/)
  assert.match(page, /\/api\/market/)
  assert.doesNotMatch(page, /eth_sendTransaction|<script[^>]+src=/)
  assert.equal(await (await request('/', 'HEAD')).text(), '')
})

test('rejects writes, arbitrary URLs and invalid sizes before any outbound request', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw Error() })
  assert.equal((await request('/api/market?size=1000', 'POST')).status, 405)
  for (const url of ['/ws','/gmo-fx/ticker?url=x','/api/daily?url=x','/gmo-fx/klines?symbol=unknown']) {
    assert.equal((await request(url)).status, 404)
  }
  for (const size of ['0', '-1', '1e3', '10.999', '1000001', '10&size=1']) {
    assert.equal((await request('/api/market?size=' + size)).status, 400)
  }
  assert.equal(upstream.mock.calls.length, 0)
})

test('fetches only fixed public feeds, preserves timestamps and never forwards credentials', async (t) => {
  const observed = { timestamp: '2026-12-01T13:20:00Z' }
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(observed))
  for (const [path, host] of [
    ['/api/daily','open.er-api.com'],
    ['/api/history','api.frankfurter.dev'],
    ['/gmo-fx/ticker','forex-api.coin.z.com'],
    ['/gmo-fx/klines?symbol=GBP_USD&interval=1min&date=20261214&priceType=ASK','forex-api.coin.z.com'],
  ]) {
    const res = await request(path)
    assert.deepEqual(await res.json(), observed)
    assert.match(res.headers.get('cache-control'), /no-store/)
    const [url, options] = upstream.mock.calls.at(-1).arguments
    assert.equal(new URL(url).hostname,host)
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'error')
  }
})

test('an unavailable API cannot silently produce demo prices', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline') })
  assert.equal((await request('/api/daily')).status, 502)
  assert.equal((await request('/api/market?size=1000.00')).status, 502)
  assert.ok(upstream.mock.calls.some(({arguments:[url]})=>url.includes('publicnode.com')))
})
