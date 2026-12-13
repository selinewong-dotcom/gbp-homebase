import { test } from 'node:test'
import assert from 'node:assert/strict'
import { midpoints, readTickers, dailyRates, referenceHistory, latest, append, dayMs } from './feeds.ts'
const now = Date.parse('2026-12-13T22:00:00Z')
const tick = (symbol, bid, ask, ms = 0, status = 'OPEN') => ({
  symbol,
  bid,
  ask,
  timestamp: new Date(now + ms).toISOString(),
  status,
})
const market = [
  tick('GBP_USD', 1.26, 1.28),
  tick('GBP_JPY', 180, 181),
  tick('EUR_GBP', 0.84, 0.85),
  tick('CHF_JPY', 161, 162, -2000),
]
const parse = (rows, prev) => readTickers({ status: 0, data: rows }, now, prev)
test('GMO direct, inverse and crossed midpoints use both sides and oldest timestamp', () => {
  const rates = midpoints(parse(market), now)
  assert.equal(rates.USD.rate, 1.27)
  assert.equal(rates.EUR.rate, (1 / 0.84 + 1 / 0.85) / 2)
  assert.equal(rates.CHF.rate, (180 / 162 + 181 / 161) / 2)
  assert.equal(rates.CHF.time, now - 2000)
  assert.equal(Object.keys(rates).length, 4)
  assert.deepEqual(midpoints(parse(market), now + 30001), {})
})
test('closed or crossed markets, skew, future ticks and replay do not produce current rates', () => {
  const rows = [
    tick('GBP_USD', 2, 1),
    tick('EUR_GBP', 0, 1),
    tick('CHF_JPY', 100, 101, -6000),
    tick('GBP_JPY', 180, 181),
  ]
  assert.deepEqual(Object.keys(midpoints(parse(rows), now)), ['JPY'])
  assert.deepEqual(midpoints(parse([tick('GBP_USD', 1, 2, 5000)]), now), {})
  const before = parse(market)
  const after = parse([tick('GBP_USD', 1, 1, -100), tick('GBP_JPY', 180, 181, 0, 'CLOSE')], before)
  const tape = append(append({}, midpoints(before, now), now), midpoints(after, now), now)
  assert.equal(tape.USD.at(-1).rate, 1.27)
  assert.equal(tape.JPY.length, 0)
  assert.equal(tape.CHF.length, 0)
})
test('daily source validates units, timestamp and individual currencies', () => {
  const body = {
    result: 'success',
    base_code: 'GBP',
    rates: { GBP: 1, USD: 1.25, IDR: 21000, CHF: -1, KWD: 0.4 },
    time_last_update_unix: now / 1000,
  }
  assert.equal(dailyRates(body, now).IDR.rate, 21000)
  assert.equal(dailyRates(body, now).CHF, undefined)
  assert.throws(() => dailyRates(body, now + dayMs * 3))
  assert.throws(() => dailyRates({ ...body, base_code: 'USD' }, now))
  assert.throws(() => dailyRates({ ...body, time_last_update_unix: now }, now))
  const feed = {
    source: 'public',
    ticks: append({}, midpoints(parse(market), now), now),
    daily: dailyRates(body, now),
    archive: {},
  }
  assert.equal(latest(feed, 'USD', now).kind, 'intraday')
  assert.equal(latest(feed, 'USD', now + 31000).kind, 'daily')
  assert.equal(latest(feed, 'USD', now + dayMs * 3).kind, 'stale')
  assert.equal(latest(feed, 'JPY', now + 31000).kind, 'stale')
})
test('reference chart tolerates missing currencies and drops future, duplicate and non-GBP data', () => {
  const row = { base: 'GBP', date: '2026-12-11', quote: 'USD', rate: 1.24 }
  const out = referenceHistory(
    [row, row, { ...row, date: '2026-12-14' }, { ...row, base: 'CHF' }, { ...row, rate: 'bad' }],
    now,
  )
  assert.deepEqual(out, { USD: [{ time: Date.parse(row.date), rate: 1.24 }] })
})
