import test from 'node:test'
import assert from 'node:assert/strict'

const tgbp = '0x27f6c8289550fce67f6b50bed1f519966afe5287'
const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
const usdt = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const factory = '0x1f98431c8ad98523631ae4a59f267346ea31f984'
const quoter = '0x61ffe014ba17989e743c5f6cb21bf9697530b21e'
const word = (x) => BigInt(x).toString(16).padStart(64, '0')
const encoded = (...values) => '0x' + values.map(word).join('')
const hex = (x) => '0x' + x.toString(16)
const response = (data) => ({ ok: true, json: async () => data })
const sqrt = (1n << 96n) / 1000000n
let caseId = 0

// Deterministic RPC fixtures. No calls to external services.
async function book(t, options = {}) {
  const { publicBook } = await import('./publicPools.ts?test=' + ++caseId)
  const swaps = [],
    calls = []
  const controller = new AbortController()
  const pools = options.multihop
    ? [
        [tgbp, usdc, 100n],
        [tgbp, weth, 500n],
        [usdc, weth, 3000n],
        [usdc, usdt, 100n],
        [weth, usdt, 500n],
      ]
    : [
        [tgbp, usdc, 100n],
        [tgbp, usdc, 500n],
      ]
  const units = (address) => ([BigInt(tgbp), BigInt(weth)].includes(address) ? 10n ** 18n : 10n ** 6n)
  const block = {
    number: '0x123',
    hash: '0x' + '11'.repeat(32),
    timestamp: hex(Math.floor(Date.now() / 1000) - (options.oldHead ? 60 : 0)),
    baseFeePerGas: hex(750000000),
  }
  function read({ method, params }, url) {
    switch (method) {
      case 'eth_chainId':
        return options.wrongChain && url.includes('publicnode') ? '0x2' : '0x1'
      case 'eth_getBlockByNumber':
        return options.reorg && params[0] === '0x123'
          ? { ...block, hash: '0x' + '22'.repeat(32) }
          : block
      case 'eth_maxPriorityFeePerGas':
        return hex(250000000)
      case 'eth_call':
        break
      default:
        throw Error('Must never send transaction requests')
    }
    assert.equal(params[1], block.number)
    const { to, data } = params[0]
    const selector = data.slice(2, 10)
    const arg = (i) => BigInt('0x' + data.slice(10 + 64 * i, 74 + 64 * i))
    calls.push(selector)
    switch (selector) {
      case 'c45a0155':
        return encoded(options.badFactory && to === quoter ? 1n : factory)
      case '313ce567':
        return encoded([tgbp, weth].includes(to) ? 18 : 6)
      case '1698ee82': {
        assert.equal(to, factory)
        const fee = arg(2)
        assert.ok([100n, 500n, 3000n, 10000n].includes(fee))
        return encoded(
          1 + pools.findIndex(([a, b, f]) => BigInt(a) === arg(0) && BigInt(b) === arg(1) && f === fee),
        )
      }
      case '0dfe1681':
        return encoded(pools[Number(to) - 1][0])
      case 'd21220a7':
        return encoded(pools[Number(to) - 1][1])
      case 'ddca3f43':
        return encoded(pools[Number(to) - 1][2])
      case '3850c7bd':
        return encoded(sqrt, 0, 0, 0, 0, 0, 1)
      case '1a686502':
        return encoded(options.onePool && BigInt(to) === 2n ? 0 : 12345678)
      case 'c6a5026a': {
        assert.equal(to, quoter)
        assert.equal(arg(4), 0n)
        const input = arg(2),
          fee = arg(3)
        if (options.multihop) {
          swaps.push({ input, fee })
          return encoded(
            (input * units(arg(1))) / units(arg(0)),
            arg(0) < arg(1) ? sqrt - 1n : sqrt + 1n,
            0,
            90000n,
          )
        }
        const forward = arg(0) === BigInt(tgbp)
        assert.equal(arg(1), BigInt(forward ? usdc : tgbp))
        swaps.push({ input, fee, forward })
        if (options.revert && forward && fee === 100n) return null
        const output = forward
          ? (input * (fee === 100n ? 101n : 99n)) / (100n * 10n ** 12n)
          : input * 10n ** 12n
        return encoded(output, forward ? sqrt - 1n : sqrt + 1n, 0, options.gas ?? 90000n)
      }
      default:
        throw Error('Unexpected selector')
    }
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('coinbase'))
      return response({
        time: new Date(Date.now() - (options.noRate || options.kraken ? 90000 : 0)).toISOString(),
        price: '2000',
      })
    if (url.includes('kraken'))
      return response({
        error: [],
        result: { XETHZGBP: [['2000', '1', Date.now() / 1000 - (options.noRate ? 90 : 0)]] },
      })
    const jobs = JSON.parse(init.body)
    assert.ok(jobs.length > 0 && jobs.length <= 20)
    // Reverse order to ensure results are matched by RPC id.
    return response(
      jobs
        .map((job) => {
          const result = read(job, url)
          return {
            jsonrpc: '2.0',
            id: job.id,
            ...(result === null ? { error: { message: 'execution reverted' } } : { result }),
          }
        })
        .reverse(),
    )
  })
  return { snapshot: (size = 1000) => publicBook(size, controller.signal), swaps, calls, controller }
}

test('pins each leg to mainnet, feeds exact outputs to following quotes and ranks after fees and gas', async (t) => {
  const { snapshot, swaps, calls } = await book(t)
  const data = await snapshot()
  assert.equal(data.rpc, 'ethereum-rpc.publicnode.com')
  assert.equal(data.block, '291')
  assert.equal(data.baseGwei, 0.75)
  assert.equal(data.tipGwei, 0.25)
  assert.equal(data.ethGBP, 2000)
  assert.equal(data.ethSource, 'Coinbase')
  assert.equal(data.poolCount, 2)
  assert.equal(data.routeCount, 2)
  assert.ok(Math.abs(data.peg - 1) < 1e-10)
  const [win, loss] = data.quotes
  assert.equal(win.rawIn, String(1000n * 10n ** 18n))
  assert.equal(win.rawOut, String(1010n * 10n ** 18n))
  assert.equal(win.gas, 0.74)
  assert.equal(win.net, 9.26)
  assert.equal(win.profitable, true)
  assert.equal(loss.net, -10.74)
  assert.equal(loss.profitable, false)
  assert.deepEqual(
    win.legs.map((x) => [x.from, x.to, x.fee, x.amount, x.output]),
    [
      ['tGBP', 'USDC', 100, 1000, 1010],
      ['USDC', 'tGBP', 500, 1010, 1010],
    ],
  )
  assert.deepEqual(swaps[2], { input: 1010000000n, fee: 500n, forward: false })
  const before = calls.filter((x) => x === '1698ee82').length
  assert.equal(before, 16)
  const refreshed = await snapshot(0.01)
  assert.equal(refreshed.quotes[0].profitable, false)
  assert.equal(calls.filter((x) => x === '1698ee82').length, before)
  assert.equal(calls.filter((x) => x === '3850c7bd').length, 4)
})
test('invalid chain and stale native trade both trigger alternate providers', async (t) => {
  const { snapshot } = await book(t, { wrongChain: true, kraken: true, gas: 110000n })
  const data = await snapshot()
  assert.equal(data.rpc, 'eth.drpc.org')
  assert.equal(data.ethSource, 'Kraken')
  assert.equal(data.quotes[0].gas, 0.8)
})
test('a single liquid pool provides spot info but cannot form a cycle', async (t) => {
  const { snapshot, swaps } = await book(t, { onePool: true })
  const data = await snapshot()
  assert.equal(data.poolCount, 1)
  assert.equal(data.routeCount, 0)
  assert.equal(data.quotes.length, 0)
  assert.equal(swaps.length, 0)
  assert.match(data.note, /Fewer than two/)
})
test('stale ETH trade leaves prices unavailable, never assumes zero gas', async (t) => {
  const { snapshot, swaps } = await book(t, { noRate: true })
  const data = await snapshot()
  assert.equal(data.ethGBP, undefined)
  assert.equal(data.quotes.length, 0)
  assert.equal(swaps.length, 0)
  assert.match(data.note, /No recent ETH/)
})
test('reverting routes are dropped while independent valid quotes remain', async (t) => {
  const { snapshot } = await book(t, { revert: true })
  const data = await snapshot()
  assert.equal(data.quotes.length, 1)
  assert.equal(data.quotes[0].profitable, false)
  assert.match(data.note, /failed to quote/)
})
for (const option of ['oldHead', 'reorg', 'badFactory'])
  test('rejects ' + option + ' instead of substituting prices', async (t) => {
    const { snapshot } = await book(t, { [option]: true })
    await assert.rejects(snapshot(), /stale|unavailable/)
  })
test('cancelled updates or fractional pennies do not trigger RPC reads', async (t) => {
  const { snapshot, controller, calls } = await book(t)
  await assert.rejects(snapshot(5.555), /Invalid GBP amount/)
  controller.abort()
  await assert.rejects(snapshot(), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})
test('only discovers relevant bridge pairs and reuses identical initial quotes on three and four hop paths', async (t) => {
  const { snapshot, swaps, calls } = await book(t, { multihop: true })
  const data = await snapshot()
  assert.equal(calls.filter((x) => x === '1698ee82').length, 36)
  assert.equal(data.routeCount, 4)
  assert.deepEqual(
    data.quotes.map((q) => q.legs.length),
    [3, 3, 4, 4],
  )
  for (const quote of data.quotes) {
    assert.equal(quote.rawOut, quote.rawIn)
    assert.equal(new Set(quote.legs.map((l) => l.from)).size, quote.legs.length)
    assert.equal(quote.legs.at(-1).to, 'tGBP')
  }
  assert.equal(swaps.length, 12)
})
