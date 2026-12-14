import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeMarketRequest, openDeviceHistory, savePaperRecord } from './ios.ts'
import { PaperMarket } from './demo/market.ts'

const ticker = 'https://forex-api.coin.z.com/public/v1/ticker'
const rpc = 'https://ethereum-rpc.publicnode.com'
const read = { method: 'eth_chainId', jsonrpc: '2.0', params: [], id: 0 }

test('the iphone sends only public feed URLs, methods and bodies to the native transport', async () => {
  const signal = new AbortController().signal
  const data = { status: 0, timestamp: '2026-12-14T12:30:01Z' }
  const messages = []
  const handler = {
    async postMessage(message) {
      messages.push(message)
      return { status: 200, body: JSON.stringify(data) }
    },
  }
  const response = await nativeMarketRequest(handler, ticker, {
    signal,
    headers: { cookie: 'private' },
  })
  assert.deepEqual(await response.json(), data)
  const body = JSON.stringify([read])
  await nativeMarketRequest(handler, rpc, { signal, method: 'POST', body })
  assert.deepEqual(messages, [
    { url: ticker, method: 'GET', body: '' },
    { url: rpc, method: 'POST', body },
  ])
  for (const url of [ticker + '?foo=bar', 'https://example.invalid', rpc])
    await assert.rejects(nativeMarketRequest(handler, url, { signal }))
  for (const jobs of [[], Array(21).fill(read), [read, { ...read, method: 'eth_sendTransaction' }]])
    await assert.rejects(
      nativeMarketRequest(handler, rpc, { signal, method: 'POST', body: JSON.stringify(jobs) }),
    )
  assert.equal(messages.length, 2)
  await assert.rejects(nativeMarketRequest(undefined, ticker, { signal }))
})

test('an aborted ticket ignores late data and prevents future requests', async () => {
  const ctl = new AbortController()
  const { promise, resolve } = Promise.withResolvers()
  let calls = 0
  const handler = {
    postMessage() {
      calls++
      return promise
    },
  }
  const request = () => nativeMarketRequest(handler, ticker, { signal: ctl.signal })
  const pending = request()
  ctl.abort()
  resolve({ status: 200, body: '{}' })
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(request(), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('device history distinguishes public estimates from demo fills and falls back to session history', async (t) => {
  const records = []
  const handlers = {
    homebaseReceipt: { postMessage: (message) => records.push(message) },
    homebaseHistory: { postMessage: (message) => assert.deepEqual(message, {}) },
  }
  globalThis.window = { webkit: { messageHandlers: handlers } }
  t.after(() => {
    delete globalThis.window
  })
  const q = new PaperMarket('tGBP').quotes(1000)[0]
  await savePaperRecord(q, false)
  await savePaperRecord({ ...q, block: '100' }, true)
  assert.deepEqual(
    records,
    ['demo', 'public'].map((source, i) => ({
      input: 1000,
      out: q.out,
      gas: q.gas,
      net: q.net,
      route: ['tGBP', ...q.legs.map((l) => l.to)],
      block: i ? '100' : '',
      source,
    })),
  )
  assert.equal(await openDeviceHistory(), true)
  handlers.homebaseHistory.postMessage = () => Promise.reject(Error())
  assert.equal(await openDeviceHistory(), false)
  delete handlers.homebaseHistory
  assert.equal(await openDeviceHistory(), false)
})
