import { test } from 'node:test'
import assert from 'node:assert/strict'
import { swap, price, discover, result, minimum, stale, gasGBP, inputRaw } from './brain.ts'
import { PaperMarket } from './market.ts'

import { history, direction } from '../fx.ts'
const now = 1700000000000
test('each leg consumes the floored prior output, including reverse and mixed decimals', () => {
  const m = new PaperMarket('GBPe', now)
  const r = m.routes.find(
    (r) => r.some((e) => e.to === 'WETH') && r.some((e) => m.pools[e.index].a === e.to),
  )
  let raw = 1000000000n
  const q = price(m.pools, r, 1000, 0.2, now)
  for (const [i, e] of r.entries()) {
    const p = m.pools[e.index]
    const [x, y] = p.a === e.from ? [p.x, p.y] : [p.y, p.x]
    const paid = raw * BigInt(1e6 - p.fee)
    raw = (y * paid) / (x * 1000000n + paid)
    assert.equal(q.legs[i].output, Number(raw) / (e.to === 'WETH' || e.to === 'DAI' ? 1e18 : 1e6))
    if (i) assert.equal(q.legs[i].amount, q.legs[i - 1].output)
  }
  assert.equal(q.out, Number(raw) / 1e6)
  assert.equal(swap(100n, 1000n, 2000n, 3000), 181n)
  assert.throws(() => swap(5n, 0n, 1n, 500))
})
test('larger sizes degrade the average cycle rate and can destroy the edge', () => {
  const m = new PaperMarket(),
    r = m.routes[0]
  const [a, b, c] = [100, 5000, 500000].map((v) => price(m.pools, r, v, 0.2, m.at))
  assert.ok(a.out / a.input > b.out / b.input && b.out / b.input > c.out / c.input)
  assert.ok(b.legs[0].impact > a.legs[0].impact && c.net < 0)
})
test('simple cycles retain parallel pool identities, exclude repeats, and cover all lengths', () => {
  for (const h of ['GBPe', 'VGBP', 'tGBP']) {
    const m = new PaperMarket(h)
    assert.deepEqual(new Set(m.routes.map((r) => r.length)), new Set([2, 3, 4]))
    for (const r of m.routes) {
      assert.equal(r[0].from, h)
      assert.equal(r.at(-1).to, h)
      for (const k of ['index', 'from']) assert.equal(new Set(r.map((e) => e[k])).size, r.length)
    }
    assert.throws(() => discover([m.pools[0], m.pools[0]], h))
  }
})
test('gas, zero, negative and stale cases never get a profitable flag', () => {
  const legs = [{ amount: 100, output: 101 }]
  assert.equal(result(legs, 1, now, now).profitable, false)
  assert.equal(result(legs, 1.01, now, now).profitable, false)
  assert.equal(result(legs, 0.1, now, now + 5000).profitable, true)
  assert.equal(result(legs, 0.1, now, now + 5001).profitable, false)
  assert.equal(gasGBP(100000, 2, 2000).toFixed(2), '0.40')
  assert.throws(() => inputRaw(0.001, 6))
})
test('deterministic sorted book, atomic fill, decay, and rejected fills leave reserves intact', () => {
  const m = new PaperMarket('GBPe', now),
    other = new PaperMarket('GBPe', now)
  const quotes = m.quotes(1000, now)
  assert.deepEqual(quotes, other.quotes(1000, now))
  assert.ok(quotes.every((q, i) => q.profitable === q.net > 0 && (!i || q.net <= quotes[i - 1].net)))
  const q = quotes[0]
  assert.throws(() => m.fill(1000, q.id, now, q.out * 2, 10, now))
  assert.throws(() => m.fill(1000, q.id, now, q.out, 10, now + 5001))
  assert.deepEqual(m.pools, other.pools)
  assert.equal(m.fill(1000, q.id, now, q.out, 10, now).out, q.out)
  assert.ok(m.quotes(1000, now).find((x) => x.id === q.id).out < q.out)
  m.advance(now + 2000)
  other.advance(now + 2000)
  assert.notDeepEqual(m.pools, other.pools)
  assert.ok(m.quotes(1000, now + 9000).every((x) => !x.profitable))
})
test('Markov probabilities sum to one', () => {
  const stats = direction(history('USD', '1H', now, now))
  assert.ok(Math.abs(stats.probabilities.reduce((a, b) => a + b, 0) - 1) < 1e-10)
})
