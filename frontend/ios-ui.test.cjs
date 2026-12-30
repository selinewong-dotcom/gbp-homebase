// optional bundled-page check after npm run build:ios, using the same jsdom as the desk tests.
const { JSDOM } = require('jsdom')
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

async function until(predicate) {
  for (let i = 0; i < 90; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(predicate(), 'iPhone desk did not finish updating')
}

test('the bundled iphone desk reads prices and reports simulated fills through native messages only', async (t) => {
  const dom = new JSDOM(readFileSync('ios/Homebase/desk.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'file:///App/desk.html',
  })
  const { window: w } = dom
  t.after(() => w.close())
  const find = (selector) => w.document.querySelector(selector)
  const button = (label) =>
    [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
  const calls = [],
    receipts = [],
    views = []
  const handlers = {
    homebaseData: {
      async postMessage(msg) {
        calls.push(msg)
        if (msg.url.endsWith('/v1/ticker')) {
          return {
            status: 200,
            body: JSON.stringify({
              status: 0,
              data: [
                {
                  symbol: 'GBP_USD',
                  bid: '1.29',
                  ask: '1.31',
                  status: 'OPEN',
                  timestamp: new Date().toISOString(),
                },
              ],
            }),
          }
        }
        return { status: 503, body: '' }
      },
    },
    homebaseReceipt: { postMessage: (msg) => receipts.push(msg) },
    homebaseHistory: { postMessage: (msg) => views.push(msg) },
  }
  const direct = t.mock.fn(() => {
    throw Error('unexpected direct network request')
  })
  Object.assign(w, {
    webkit: { messageHandlers: handlers },
    Response,
    AbortController,
    AbortSignal,
    fetch: direct,
    WebSocket: direct,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  })
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  w.eval(find('script').textContent)
  await until(() => find('#landing')?.shadowRoot?.querySelector('nav button'))
  const landing = find('#landing').shadowRoot
  const choices = landing.querySelectorAll('nav button')
  assert.equal(choices.length, 6)
  choices[2].click()
  await until(() => landing.querySelector('.forecast').textContent.includes('GBP / IDR'))
  assert.match(landing.querySelector('.forecast').textContent, /Demo/)
  landing.querySelector('#add').click()
  assert.ok(landing.querySelector('dialog').open)
  landing.querySelector('#save').click()
  await until(() => landing.querySelector('#list').textContent.includes('21,500'))
  landing.querySelector('#list button').click()
  await until(() => !landing.querySelector('#list').textContent)
  landing.querySelector('.close').click()
  assert.equal(calls.length, 0)
  landing.querySelector('.deskLink').click()
  await until(
    () => find('.big')?.textContent === '1.30000' && calls.some((c) => c.url.includes('drpc.org')),
  )
  assert.equal(button('Public data').getAttribute('aria-pressed'), 'true')
  assert.ok(button('Simulate Atomic Hop').disabled)
  assert.ok(!button('Live') && !button('Connect wallet'))
  assert.ok(calls.some((c) => c.url.startsWith('https://api.frankfurter.dev/')))
  assert.ok(calls.some((c) => c.url.startsWith('https://open.er-api.com/')))
  button('Paper only').click()
  await until(() => find('dialog').open)
  assert.match(find('dialog').textContent, /Live execution is unavailable/)
  button('Back to dashboard').click()
  await until(() => !find('dialog').open)
  button('History').click()
  await until(() => views.length === 1)
  button('Demo').click()
  await until(() => !button('Simulate Atomic Hop').disabled)
  button('Simulate Atomic Hop').click()
  await until(() => receipts.length && find('dialog').open)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].source, 'demo')
  assert.equal(receipts[0].input, 1000)
  assert.equal(receipts[0].route[0], receipts[0].route.at(-1))
  button('Back to dashboard').click()
  await until(() => !find('dialog').open)
  delete handlers.homebaseHistory
  button('History').click()
  await until(() => find('.record'))
  assert.equal(direct.mock.calls.length, 0)
})
