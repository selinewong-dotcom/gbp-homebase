import { test } from 'node:test'
import assert from 'node:assert/strict'
import { intraday } from './intraday.ts'

const minute = 60_000
const day = 1440 * minute
const row = (open, value) => ({
  openTime: String(open),
  open: String(value),
  low: String(value),
  high: String(value),
  close: String(value),
})
const load = (currency) => intraday(currency, new AbortController().signal)
function fixture(t, time, response) {
  let now = Date.parse(time)
  t.mock.method(Date, 'now', () => now)
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    urls.push(url)
    const params = Object.fromEntries(new URL(url, 'http://localhost').searchParams)
    const result = await response(params, init, now)
    if (result instanceof Response) return result
    return Response.json({ status: 0, responsetime: new Date(now).toISOString(), data: result })
  })
  return {
    urls,
    advance: () => {
      now += minute
    },
  }
}

test('the 06:00 JST boundary uses one complete session, then two across New Year', async (t) => {
  const end = Date.parse('2026-12-31T21:00:00Z')
  const { urls, advance } = fixture(t, '2026-12-31T21:00:37Z', ({ date, priceType }) => {
    const begin = date === '20261231' ? end - day : end
    return Array.from({ length: 1440 }, (_, i) =>
      row(begin + i * minute, priceType === 'BID' ? '1.28' : '1.30'),
    )
  })
  const points = await load('USD')
  assert.equal(points.length, 1440)
  assert.deepEqual(points[0], { time: end - day + minute, rate: 1.29 })
  assert.deepEqual(points.at(-1), { time: end, rate: 1.29 })
  assert.equal(urls.length, 2)
  for (const url of urls) {
    const u = new URL(url)
    assert.equal(u.origin + u.pathname, 'https://forex-api.coin.z.com/public/v1/klines')
    assert.equal(u.searchParams.get('symbol'), 'GBP_USD')
    assert.equal(u.searchParams.get('interval'), '1min')
    assert.equal(u.searchParams.get('date'), '20261231')
  }
  advance()
  const next = await load('USD')
  assert.equal(next.length, 1440)
  assert.equal(next[0].time, end - day + 2 * minute)
  assert.equal(next.at(-1).time, end + minute)
  await load('USD')
  assert.equal(urls.length, 4)
  assert.match(urls[2], /date=20270101/)
  advance()
  assert.equal((await load('USD')).at(-1).time, end + 2 * minute)
  assert.equal(urls.length, 6)
})

test('inverse quotes use reciprocal sides, retaining one day when the other fails', async (t) => {
  const { urls } = fixture(t, '2027-01-05T14:03:00Z', ({ date, priceType }, _, now) => {
    if (date === '20270104') return new Response(null, { status: 503 })
    return [row(now - minute, priceType === 'BID' ? '0.80' : '0.82')]
  })
  const points = await load('EUR')
  assert.equal(points.length, 1)
  assert.ok(Math.abs(points[0].rate - (1 / 0.82 + 1 / 0.8) / 2) < 1e-12)
  assert.ok(urls.every((url) => url.includes('symbol=EUR_GBP')))
})

test('CHF crosses only simultaneous bid and ask pairs, reusing JPY observations', async (t) => {
  const { urls } = fixture(t, '2027-01-12T21:00:00Z', ({ symbol, priceType }, _, now) => {
    const bid = priceType === 'BID'
    if (symbol === 'GBP_JPY') return [row(now - minute, bid ? 200 : 202), row(now - 2 * minute, 201)]
    return [row(now - 3 * minute, 180), row(now - minute, bid ? 179 : 182)]
  })
  const points = await load('CHF')
  assert.equal(points.length, 1)
  assert.ok(Math.abs(points[0].rate - (200 / 182 + 202 / 179) / 2) < 1e-12)
  assert.deepEqual(await load('JPY'), [
    { time: Date.now() - minute, rate: 201 },
    { time: Date.now(), rate: 201 },
  ])
  assert.equal(urls.length, 4)
})

test('broken, unpaired, contradictory, future and still forming candles leave gaps', async (t) => {
  fixture(t, '2027-02-01T21:00:00Z', ({ priceType }, _, now) => {
    const bar = (i, p = 1.25) => row(now - i * minute, p)
    const data = [
      null,
      bar(5),
      bar(5),
      bar(10),
      bar(10, 1.26),
      bar(0),
      bar(-1),
      bar(2, 0),
      bar(3, 'NaN'),
      bar(4, '0x10'),
      bar(6.5),
      bar(7, -1),
      bar(9, 'Infinity'),
      bar(1),
      bar(1441),
      { ...bar(11), high: '1.21' },
      bar(14),
      bar(12, priceType === 'BID' ? 1.26 : 1.24),
    ]
    if (priceType === 'BID') data.push(bar(8))
    return Response.json({ status: 0, data, responsetime: new Date(now - 500).toISOString() })
  })
  assert.deepEqual(await load('USD'), [
    { time: Date.now() - 13 * minute, rate: 1.25 },
    { time: Date.now() - 4 * minute, rate: 1.25 },
  ])
})

test('use the Vite proxy only over local HTTP and avoid unsupported intraday requests', async (t) => {
  const { urls } = fixture(t, '2027-02-12T21:00:00Z', () => [])
  assert.deepEqual(await load('IDR'), [])
  assert.deepEqual(await load('KWD'), [])
  assert.equal(urls.length, 0)
  t.after(() => {
    delete globalThis.location
  })
  for (const host of [
    'http://localhost:4173',
    'http://127.0.0.1:5173',
    'https://localhost',
    'https://example.org',
  ]) {
    globalThis.location = new URL(host)
    assert.deepEqual(await load('USD'), [])
    assert.ok(
      urls
        .at(-1)
        .startsWith(host.startsWith('http:') ? '/gmo-fx/klines?' : 'https://forex-api.coin.z.com/'),
    )
  }
})

test('bad HTTP responses and unusable provider payloads reject instead of returning invented prices', async (t) => {
  let body
  fixture(t, '2027-02-18T21:00:00Z', () => body.clone())
  for (const response of [
    new Response(null, { status: 429 }),
    Response.json({ status: 1, data: [] }),
    Response.json({ status: 0, data: {} }),
    Response.json({ status: 0, responsetime: '?', data: [] }),
  ]) {
    body = response
    await assert.rejects(load('JPY'), /GMO/)
  }
})

test('abort cancels active requests and prevents already cancelled work', async (t) => {
  const controller = new AbortController()
  const signals = []
  fixture(t, '2027-03-01T14:00:00Z', (_, { signal }) => {
    signals.push(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const pending = intraday('CHF', controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(intraday('USD', controller.signal), { name: 'AbortError' })
  assert.equal(signals.length, 8)
  assert.ok(signals.every((s) => s.aborted))
})
