import { test } from 'node:test'
import assert from 'node:assert/strict'
import { submitOrder, packPath } from './order.ts'
import { executeAtomic, canExecute } from './paper-wallet.mjs'
const addr = (n) => '0x' + n.toString(16).padStart(40, '0')
const user = addr(3)
const config = {
  home: 'GBPe',
  chainId: 31337,
  router: addr(9),
  tokens: {
    GBPe: { address: addr(1), decimals: 6 },
    USDC: { address: addr(2), decimals: 6 },
  },
}
const now = 1800000000000
const quote = {
  block: '22222',
  profitable: true,
  at: now,
  input: 1000,
  rawIn: '1000000000',
  rawOut: '1010000000',
  gasRaw: '700000',
  baseWei: '1000000000',
  tipWei: '1000000000',
  nativeGbpMicro: '2000000000',
  legs: [
    { from: 'GBPe', to: 'USDC', id: addr(5), fee: 100 },
    { from: 'USDC', to: 'GBPe', id: addr(6), fee: 500 },
  ],
}
const hash = '0x' + '12'.repeat(32)
function harness(overrides = {}) {
  const calls = [],
    encoded = []
  const responses = {
    eth_accounts: [user],
    eth_chainId: '0x7a69',
    eth_estimateGas: '0x30d40',
    eth_call: '0x' + 1010000000n.toString(16).padStart(64, '0'),
    eth_sendTransaction: hash,
    ...overrides,
  }
  let time = now
  const rpc = async (method, params) => {
    calls.push({ method, params })
    const res = responses[method]
    if (typeof res === 'function') return res()
    if (res === undefined) throw Error('Unexpected wallet method')
    return res
  }
  const encode = (params) => {
    encoded.push(params)
    return '0x' + params.amountOutMinimum.toString(16)
  }
  const submit = (changes = {}, bps = 500) =>
    submitOrder(rpc, encode, user, config, { ...quote, ...changes }, bps, () => time)
  return { calls, encoded, responses, submit, advance: (ms) => (time += ms) }
}
test('wallet encodes two fee tiers with 24 bits per fee and enforces a simple loop', () => {
  const [a, b] = quote.legs
  assert.equal(
    packPath(config, [a, b]),
    addr(1) + '000064' + addr(2).slice(2) + '0001f4' + addr(1).slice(2),
  )
  assert.throws(() => packPath(config, [a, { ...b, fee: a.fee }]))
  assert.throws(() => packPath(config, [a, { ...b, id: a.id }]))
  assert.throws(() => packPath(config, [a, { ...b, fee: 2 }]))
  assert.throws(() => packPath(config, [a, { ...b, to: 'USDC' }]))
})
test('submission guards full EIP-1559 gas ceiling, then simulates the precise calldata sent', async () => {
  const h = harness()
  assert.equal(await h.submit(), hash)
  assert.equal(h.encoded[0].amountOutMinimum, 1000700001n)
  const final = h.encoded[1]
  assert.equal(final.deadline, BigInt(now / 1000 + 45))
  assert.equal(final.amountIn, 1000000000n)
  assert.equal(final.recipient, user)
  // 240,000 units at 3 gwei and £2,000 per native coin cost £1.44.
  assert.equal(final.amountOutMinimum, 1001440001n)
  const sim = h.calls.find((c) => c.method === 'eth_call').params[0]
  const send = h.calls.filter((c) => c.method === 'eth_sendTransaction')
  assert.equal(send.length, 1)
  assert.equal(sim.gas, '0x3a980')
  assert.equal(sim.to, config.router)
  assert.deepEqual(send[0].params[0], { ...sim, chainId: '0x7a69' })
})
test('tighter slippage limit rounds up to a whole raw unit', async () => {
  const h = harness()
  await h.submit({ rawOut: '1010000001' }, 5)
  assert.equal(h.encoded.at(-1).amountOutMinimum, 1009495001n)
})
test('invalid quote, insufficient gas-adjusted profit and stale quote block submission', async () => {
  const h = harness()
  for (const p of [
    { rawIn: '100' },
    { block: undefined },
    { at: now - 5001 },
    { rawOut: '1000700000' },
    { rawOut: '1001440000' },
    { profitable: false },
  ]) {
    await assert.rejects(h.submit(p))
  }
  for (const bps of [0, 501, 1.1]) await assert.rejects(h.submit({}, bps))
  assert.ok(!h.calls.some((c) => c.method === 'eth_sendTransaction'))
})
test('wallet, chain, quote age and router result are checked again after preflight', async () => {
  for (const failure of ['account', 'network', 'late', 'low', 'reverted']) {
    const h = harness()
    h.responses.eth_call = () => {
      if (failure === 'account') h.responses.eth_accounts = [addr(7)]
      if (failure === 'network') h.responses.eth_chainId = '0x1'
      if (failure === 'late') h.advance(5200)
      if (failure === 'low') return '0x' + '0'.repeat(64)
      if (failure === 'reverted') throw Error('reverted')
      return '0x' + 1010000000n.toString(16).padStart(64, '0')
    }
    await assert.rejects(h.submit())
    assert.ok(!h.calls.some((c) => c.method === 'eth_sendTransaction'))
  }
})
test('paper builds have no transaction path', async () => {
  assert.equal(canExecute, false)
  await assert.rejects(executeAtomic())
})

test('18-decimal home token preserves a one-unit edge above the maximum gas cost', async () => {
  const market = {
    ...config,
    tokens: { ...config.tokens, GBPe: { address: addr(1), decimals: 18 } },
  }
  const scale = 10n ** 18n
  const input = 1000n * scale
  const output = input + (144n * scale) / 100n + 1n
  const q = { ...quote, rawIn: String(input), rawOut: String(output), gasRaw: String(scale) }
  const h = harness({ eth_call: '0x' + output.toString(16).padStart(64, '0') })
  const encode = (params) => {
    h.encoded.push(params)
    return '0x00'
  }
  const rpc = async (method) => h.responses[method]
  assert.equal(await submitOrder(rpc, encode, user, market, q, 500, () => now), hash)
  assert.equal(h.encoded.at(-1).amountOutMinimum, output)
  await assert.rejects(
    submitOrder(rpc, encode, user, market, { ...q, rawOut: String(output - 1n) }, 500, () => now),
  )
})
