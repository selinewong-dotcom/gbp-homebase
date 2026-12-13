import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PaperMarket } from './market.ts'

test('standalone preview matches every Rust route at five sizes and 24 market ticks', () => {
  const path = 'engine/target/debug/examples/stream' + (process.platform === 'win32' ? '.exe' : '')
  const changes = [100, 1000, 5000, 10000, 1234.56]
  const inputs = changes.map((trade_size_gbp) =>
    JSON.stringify({ kind: 'trade_size_gbp', trade_size_gbp }),
  )
  for (let n = 0; n < 24; n++) inputs.push('tick')
  const output = execFileSync(path, [], {
    input: inputs.join('\n') + '\n',
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  const market = new PaperMarket()
  for (const [index, line] of output.trim().split('\n').slice(1).entries()) {
    if (index >= changes.length) market.advance()
    const quotes = market.quotes(changes[index] ?? changes.at(-1))
    const rust = JSON.parse(line)
    assert.equal(rust.quotes.length, quotes.length)
    for (const [i, q] of quotes.entries()) {
      const r = rust.quotes[i]
      assert.deepEqual(
        r.legs.map((l) => l.id),
        q.legs.map((l) => l.id),
      )
      assert.equal(r.out, q.out)
      assert.equal(r.gas, q.gas)
      assert.equal(r.profitable, q.profitable)
    }
  }
})
