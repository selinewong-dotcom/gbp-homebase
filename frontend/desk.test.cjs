// Run with npm run test:ui after building and installing jsdom@20.
const { JSDOM } = require('jsdom')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
async function until(predicate) {
  for (let i = 0; i < 80; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(predicate(), 'UI state failed to settle')
}

for (const rust of [false, true])
  test(
    (rust ? 'Rust session over test pipe' : 'Standalone preview') +
      ' with chart, ticket, fills, history and live gate',
    async () => {
      const html = fs.readFileSync('dist/index.html', 'utf8')
      const dom = new JSDOM(html, {
        runScripts: 'outside-only',
        pretendToBeVisual: true,
        url: rust ? 'http://127.0.0.1:5173/#desk' : 'file:///demo/index.html#desk',
      })
      const { window: w } = dom
      const doc = w.document
      const find = (s) => doc.querySelector(s)
      const all = (s) => Array.from(doc.querySelectorAll(s))
      const wait = () => new Promise((r) => setTimeout(r, 80))
      const button = (t) => all('button').find((b) => b.textContent.trim() === t)
      w.ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
      w.HTMLElement.prototype.getBoundingClientRect = () => ({
        width: 660,
        height: 260,
        x: 0,
        y: 0,
        left: 0,
        top: 0,
      })
      w.HTMLDialogElement.prototype.showModal = function () {
        this.open = true
      }
      w.HTMLDialogElement.prototype.close = function () {
        this.open = false
      }
      let child
      const sent = []
      if (rust) {
        // Use the real compiled Rust session and a line transport. The server crate tests the WebSocket handshake separately.
        w.WebSocket = class {
          readyState = 1
          constructor(url) {
            assert.equal(url, 'ws://localhost:8080/ws')
            child = spawn(
              path.resolve(
                'engine/target/debug/examples/stream' + (process.platform === 'win32' ? '.exe' : ''),
              ),
            )
            createInterface({ input: child.stdout }).on('line', (data) => this.onmessage?.({ data }))
          }
          send(text) {
            sent.push(JSON.parse(text))
            child.stdin.write(text + '\n')
          }
          close() {
            child.kill()
          }
        }
      }
      try {
        w.eval(find('script').textContent)
        await new Promise((r) => setTimeout(r, 650))
        assert.equal(button('Public data').getAttribute('aria-pressed'), 'true')
        assert.equal(all('.row').length, 0)
        assert.equal(find('.big').textContent, 'N/A')
        assert.equal(find('.fx-candles'), null)
        assert.equal(button('Simulate Atomic Hop').disabled, true)
        find('[aria-label="About slippage"]').click()
        await wait()
        assert.match(find('dialog').textContent, /£1,010.00/)
        assert.match(find('dialog').textContent, /£1.01/)
        assert.match(find('dialog').textContent, /£1,008.99/)
        find('[aria-label="Close"]').click()
        button('Demo').click()
        await until(() => all('.row').length === 38 && find('.fx-candles'))
        assert.equal(all('.row').length, 38)
        assert.equal(all('.currency').length, 6)
        assert.equal(find('#amount').value, '1,000')
        assert.ok(find('.fx-candles'))
        if (rust) assert.match(find('.speed').textContent, /Eval .*µs/)
        find('[aria-label="Line chart"]').click()
        await wait()
        assert.ok(find('.fx-trace'))
        find('[aria-label="Candlestick chart"]').click()
        await wait()
        const initial = find('.big').textContent
        all('.currency')[1].click()
        await wait()
        assert.notEqual(find('.big').textContent, initial)
        button('7D').click()
        await wait()
        assert.equal(button('7D').getAttribute('aria-pressed'), 'true')
        all('.row')[1].click()
        await wait()
        assert.equal(all('tbody tr').length, 4)
        button('£5,000').click()
        await wait()
        assert.equal(find('#amount').value, '5,000')
        button('Custom').click()
        await wait()
        assert.ok(find('input[type=number]'))
        await until(() => !button('Simulate Atomic Hop').disabled)
        button('Simulate Atomic Hop').click()
        await until(() => find('dialog').open)
        assert.ok(find('dialog').open)
        assert.match(find('dialog').textContent, /Hop simulated/)
        button('Back to dashboard').click()
        await wait()
        button('Live').click()
        await wait()
        assert.match(find('dialog').textContent, /Live mode unavailable/)
        const reason = find('dialog').textContent
        assert.match(reason, rust ? /LIVE_CONFIG/ : /standalone preview/)
        if (rust) assert.match(reason, /viem/)
        assert.equal(button('Connect wallet'), undefined)
        button('Stay in paper mode').click()
        await wait()
        all('nav button')[1].click()
        await wait()
        assert.equal(all('.record').length, 1)
        if (rust) {
          assert.equal(sent.at(-2).trade_size_gbp, '5000.00')
          assert.equal(sent.at(-1).kind, 'fill')
          assert.match(sent.at(-1).rawOut, /^\d+$/)
        }
      } finally {
        child?.kill()
        w.close()
      }
    },
  )
test('public UI uses provider timestamps, no fill or wallet command, rejects expired quotes', async () => {
  const html = fs.readFileSync('dist/index.html', 'utf8')
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://127.0.0.1:5173/#desk',
  })
  const w = dom.window,
    doc = w.document
  const find = (s) => doc.querySelector(s)
  const button = (t) =>
    Array.from(doc.querySelectorAll('button')).find((b) => b.textContent.trim() === t)
  let now = Date.now()
  const original = now
  w.Date.now = () => now
  w.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const sent = []
  const fxCalls = []
  w.fetch = async (url) => {
    fxCalls.push(url)
    let data
    if (url === '/gmo-fx/ticker')
      data = {
        status: 0,
        data: [
          {
            symbol: 'GBP_USD',
            bid: '1.29',
            ask: '1.31',
            status: 'OPEN',
            timestamp: new Date(original - 500).toISOString(),
          },
        ],
      }
    else if (url.includes('open.er-api.com'))
      data = {
        result: 'success',
        base_code: 'GBP',
        time_last_update_unix: Math.floor(original / 1000) - 6000,
        rates: { GBP: 1, USD: 1.26, IDR: 21000, KWD: 0.4 },
      }
    else if (url.includes('api.frankfurter.dev'))
      data = Array.from({ length: 7 }, (_, i) => ({
        base: 'GBP',
        quote: 'USD',
        date: new Date(original - (7 - i) * 86400000).toISOString().slice(0, 10),
        rate: 1.2 + i / 100,
      }))
    else throw Error('unexpected request')
    return { ok: true, json: async () => data }
  }
  w.WebSocket = class {
    readyState = 1
    constructor() {
      setTimeout(() => this.receive({ kind: 'hello', live: null, public: true }), 20)
    }
    receive(msg) {
      this.onmessage?.({ data: JSON.stringify(msg) })
    }
    send(text) {
      const cmd = JSON.parse(text)
      sent.push(cmd)
      if (cmd.kind !== 'trade_size_gbp' || !cmd.public) return
      this.receive({
        kind: 'quotes',
        public: true,
        seq: cmd.seq,
        at: original,
        block: '123',
        blockTime: original - 12000,
        baseGwei: 1.1,
        tipGwei: 0.2,
        ethGBP: 2000,
        ethAt: original - 2000,
        ethSource: 'Coinbase',
        poolCount: 2,
        routeCount: 2,
        rpc: 'example.test',
        total: 2,
        eval_us: 50,
        peg: 1.3,
        quotes: [
          {
            input: 1000,
            out: 1010,
            net: 9.1,
            gross: 1,
            gas: 0.9,
            id: '1',
            at: original,
            block: '123',
            profitable: true,
            legs: [
              {
                id: 'abc',
                venue: 'Uni',
                from: 'tGBP',
                to: 'USDC',
                amount: 1000,
                output: 1300,
                impact: 0.002,
                fee: 100,
              },
              {
                id: 'def',
                venue: 'Uni',
                from: 'USDC',
                to: 'tGBP',
                amount: 1300,
                output: 1010,
                impact: 0.002,
                fee: 500,
              },
            ],
          },
        ],
      })
    }
  }
  try {
    w.eval(find('script').textContent)
    await until(() => find('.row') && find('.fx-trace'))
    assert.ok(fxCalls.includes('/gmo-fx/ticker'))
    assert.equal(find('.big').textContent, '1.30000')
    assert.match(find('.fx-source').textContent, /GMO Coin/)
    assert.match(doc.querySelectorAll('.asof')[4].textContent, /Daily/)
    assert.equal(find('.count').textContent, '1')
    assert.match(find('.pool-info').textContent, /Block 123/)
    assert.ok(sent[0].public && !sent[0].live && sent[0].home === 'tGBP')
    button('Simulate Atomic Hop').click()
    await until(() => find('dialog').open)
    assert.match(find('dialog').textContent, /Paper estimate from Ethereum block 123/)
    assert.equal(sent.length, 1)
    button('Back to dashboard').click()
    now += 31000
    await until(() => find('.big').textContent === '1.26000')
    assert.match(find('.fx-source').textContent, /ExchangeRate-API/)
    assert.match(find('.fx-peg').textContent, /N\/A/)
    assert.equal(find('.count').textContent, '0')
    assert.equal(button('Simulate Atomic Hop').disabled, true)
    assert.match(find('.pnl').textContent, /Stale/)
  } finally {
    w.close()
  }
})
