import { marketRequest } from './ios.ts'
// Mainnet read-only market data. No account, wallet or transaction-sending RPC.
import { discover, inputRaw, value } from './demo/brain.ts'
import type { Pair, Leg, Quote } from './demo/brain.ts'

export type PublicBook = {
  quotes: Quote[]
  block: string
  blockTime: number
  at: number
  peg?: number
  baseGwei: number
  tipGwei: number
  ethGBP?: number
  ethAt?: number
  ethSource?: string
  poolCount: number
  routeCount: number
  rpc: string
  note?: string
}

// https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments
const factory = '0x1f98431c8ad98523631ae4a59f267346ea31f984'
const quoter = '0x61ffe014ba17989e743c5f6cb21bf9697530b21e'
const rpcs = ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org']
const tokens: Record<string, [string, number]> = {
  tGBP: ['0x27f6c8289550fce67f6b50bed1f519966afe5287', 18],
  USDC: ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 6],
  EURC: ['0x1abaea1f7c830bd89acc67ec4af516284b1bc33c', 6],
  WETH: ['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 18],
  USDT: ['0xdac17f958d2ee523a2206206994597c13d831ec7', 6],
}
const tiers = [100, 500, 3000, 10000]
const home = 'tGBP'
const zero = '0x' + '0'.repeat(40)
const MAX_ROUTES = 32
type Job = { method: string; params: unknown[] }
type Batch = (jobs: Job[], allowRevert?: boolean) => Promise<unknown[]>
type Native = { ethGBP: number; ethAt: number; ethSource: string; priceMicro: bigint }
type ActivePair = Pair & { liquidity: bigint; sqrt: bigint }

function check(ok: unknown, msg = 'Invalid Ethereum response'): asserts ok {
  if (!ok) throw Error(msg)
}
function word(v: bigint | string) {
  const hex = typeof v === 'string' ? v.slice(2) : v.toString(16)
  check(/^[0-9a-f]{1,64}$/i.test(hex))
  return hex.padStart(64, '0')
}
function decode(v: unknown, n = 1) {
  check(typeof v === 'string' && v.length === 2 + 64 * n && /^0x[\da-f]+$/i.test(v))
  return Array.from({ length: n }, (_, i) => BigInt('0x' + v.slice(2 + i * 64, 66 + i * 64)))
}
function address(v: unknown) {
  const [a] = decode(v)
  check(a < 1n << 160n)
  return '0x' + a.toString(16).padStart(40, '0')
}
function quantity(v: unknown) {
  check(typeof v === 'string' && /^0x[\da-f]{1,64}$/i.test(v))
  return BigInt(v)
}
function makeBatch(rpc: string, signal: AbortSignal): Batch {
  return async (jobs, allowRevert = false) => {
    const out: unknown[] = []
    for (let start = 0; start < jobs.length; start += 20) {
      const calls = jobs.slice(start, start + 20).map((job, id) => ({ jsonrpc: '2.0', id, ...job }))
      const response = await marketRequest(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal,
        body: JSON.stringify(calls),
      })
      check(response.ok, 'Ethereum provider unavailable')
      const rows = await response.json()
      check(Array.isArray(rows) && rows.length === calls.length, 'Incomplete RPC batch')
      const byId = new Map(rows.map((row) => [row?.id, row]))
      for (const { id } of calls) {
        const row = byId.get(id)
        check(row?.jsonrpc === '2.0', 'Missing RPC result')
        if (allowRevert && row.error && /revert/i.test(String(row.error.message))) out.push(null)
        else {
          check(!row.error && row.result != null, 'Ethereum request failed')
          out.push(row.result)
        }
      }
    }
    return out
  }
}
function freshEth(at: number) {
  const age = Date.now() - at
  return age >= -5000 && age <= 60000
}
function native(price: unknown, at: number, source: string): Native {
  check(
    typeof price === 'string' &&
      /^\d{1,9}(\.\d{1,18})?$/.test(price) &&
      Number(price) > 0 &&
      freshEth(at),
    'Stale ETH/GBP',
  )
  const [whole, fraction = ''] = price.split('.')
  const micro =
    BigInt(whole + fraction.slice(0, 6).padEnd(6, '0')) + (/[1-9]/.test(fraction.slice(6)) ? 1n : 0n)
  return { ethGBP: Number(price), ethAt: at, ethSource: source, priceMicro: micro }
}
async function nativeRate(signal: AbortSignal): Promise<Native | undefined> {
  // Use an exchange trade timestamp. Receipt time cannot establish trade freshness.
  for (const url of [
    'https://api.exchange.coinbase.com/products/ETH-GBP/ticker',
    'https://api.kraken.com/0/public/Trades?pair=ETHGBP&count=1',
  ]) {
    try {
      const res = await marketRequest(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1950)]),
        cache: 'no-store',
      })
      check(res.ok)
      const obj = await res.json()
      if (url.includes('coinbase')) return native(obj.price, Date.parse(obj.time), 'Coinbase')
      check(Array.isArray(obj.error) && obj.error.length === 0)
      const last = (obj.result.XETHZGBP ?? obj.result.ETHGBP)?.at(-1)
      return native(last[0], Math.floor(last[2] * 1000), 'Kraken')
    } catch {
      if (signal.aborted) return
    }
  }
}
const read = (to: string, data: string, block: string): Job => ({
  method: 'eth_call',
  params: [{ to, data: '0x' + data }, block],
})
const addr = (symbol: string) => tokens[symbol][0]
const precision = (symbol: string) => tokens[symbol][1]
const catalogues = new Map<string, { expires: number; block: bigint; pairs: Pair[] }>()
async function catalogue(rpc: string, batch: Batch, block: string, at: number) {
  // Cache only immutable deployments, never prices, liquidity, gas or quotes.
  const cache = catalogues.get(rpc)
  if (cache && cache.expires > at && cache.block <= BigInt(block)) return cache.pairs
  const symbols = Object.keys(tokens)
  const pairs: Pair[] = []
  for (const [i, s] of symbols.entries())
    for (const t of symbols.slice(i + 1)) {
      const [a, b] = addr(s) < addr(t) ? [s, t] : [t, s]
      for (const fee of tiers) pairs.push({ a, b, fee, id: '', venue: 'Uniswap v3' })
    }
  const lookup = (p: Pair) =>
    read(factory, '1698ee82' + word(addr(p.a)) + word(addr(p.b)) + word(BigInt(p.fee)), block)
  const direct = pairs.filter((p) => p.a === home || p.b === home)
  const responses = await batch([
    read(quoter, 'c45a0155', block),
    ...symbols.map((s) => read(addr(s), '313ce567', block)),
    ...direct.map(lookup),
  ])
  check(address(responses[0]) === factory, 'Quoter factory mismatch')
  symbols.forEach((s, i) =>
    check(decode(responses[i + 1])[0] === BigInt(precision(s)), 'Token decimals mismatch'),
  )
  direct.forEach((p, i) => (p.id = address(responses[i + 1 + symbols.length])))
  const exits = direct.filter((p) => p.id !== zero)
  const neighbours = new Set(exits.map((p) => (p.a === home ? p.b : p.a)))
  // A simple 3- or 4-hop cycle needs two distinct neighbours of tGBP.
  // Each internal edge must touch at least one of those neighbours.
  const bridges =
    neighbours.size < 2
      ? []
      : pairs.filter((p) => p.a !== home && p.b !== home && (neighbours.has(p.a) || neighbours.has(p.b)))
  const linked = await batch(bridges.map(lookup))
  bridges.forEach((p, i) => (p.id = address(linked[i])))
  const deployed = exits.concat(bridges.filter((p) => p.id !== zero))
  check(new Set(deployed.map((p) => p.id)).size === deployed.length, 'Duplicate pool')
  // A single GBP exit cannot form a valid return path using distinct pools.
  const needed = new Set(exits.map((p) => p.id))
  if (exits.length >= 2) {
    for (const route of discover(deployed, home))
      for (const edge of route) needed.add(deployed[edge.index].id)
  }
  const candidates = deployed.filter((p) => needed.has(p.id))
  const meta = await batch(
    candidates.flatMap((p) =>
      ['c45a0155', '0dfe1681', 'd21220a7', 'ddca3f43'].map((fn) => read(p.id, fn, block)),
    ),
  )
  candidates.forEach((p, i) => {
    const [f, a, b, fee] = meta.slice(i * 4, i * 4 + 4)
    check(
      address(f) === factory &&
        address(a) === addr(p.a) &&
        address(b) === addr(p.b) &&
        decode(fee)[0] === BigInt(p.fee),
      'V3 identity mismatch',
    )
  })
  return candidates
}
async function activePools(pairs: Pair[], batch: Batch, block: string) {
  const rows = await batch(
    pairs.flatMap((p) => [read(p.id, '3850c7bd', block), read(p.id, '1a686502', block)]),
  )
  return pairs.flatMap((p, i) => {
    const [sqrt, , , , , , unlocked] = decode(rows[i * 2], 7)
    const [liquidity] = decode(rows[i * 2 + 1])
    if (!liquidity || !sqrt || unlocked !== 1n) return []
    check(
      liquidity < 1n << 128n &&
        sqrt >= 4295128739n &&
        sqrt < 1461446703485210103287273052203988822378723970342n,
    )
    return [{ ...p, liquidity, sqrt }]
  })
}
function spot(p: ActivePair, from: string) {
  const raw = (Number(p.sqrt) / 2 ** 96) ** 2
  return p.a === from ? raw : 1 / raw
}
async function quoteRoutes(
  batch: Batch,
  block: string,
  pools: ActivePair[],
  routes: ReturnType<typeof discover>,
  input: bigint,
) {
  const paths = routes
    .slice(0, MAX_ROUTES)
    .map((route) => ({ route, legs: [] as Leg[], raw: input, gas: 0n }))
  for (let i = 0; i < 4; i++) {
    const jobs = new Map<string, Job>()
    const active = paths.filter((row) => row.raw > 0n && i < row.route.length)
    if (!active.length) break
    const keys = active.map((row) => {
      const { from, to, index } = row.route[i]
      // quoteExactInputSingle((address,address,uint256,uint24,uint160))
      const key =
        'c6a5026a' +
        word(addr(from)) +
        word(addr(to)) +
        word(row.raw) +
        word(BigInt(pools[index].fee)) +
        word(0n)
      jobs.set(key, read(quoter, key, block))
      return key
    })
    const answers = await batch([...jobs.values()], true)
    const lookup = new Map([...jobs.keys()].map((k, n) => [k, answers[n]]))
    active.forEach((row, n) => {
      const answer = lookup.get(keys[n])
      if (answer == null) {
        row.raw = 0n
        return
      }
      const [output, after, , gas] = decode(answer, 4)
      // The Quoter can return a partial fill if a swap reaches the absolute price limit.
      if (
        !output ||
        !gas ||
        after <= 4295128740n ||
        after >= 1461446703485210103287273052203988822378723970341n
      ) {
        row.raw = 0n
        return
      }
      const { index, from, to } = row.route[i]
      const p = pools[index]
      const before = Number(row.raw) * spot(p, from) * (1 - p.fee / 1e6)
      const { a, b, venue, fee, id } = p
      row.legs.push({
        id,
        venue,
        fee,
        a,
        b,
        from,
        to,
        amount: value(row.raw, precision(from)),
        output: value(output, precision(to)),
        impact: Math.max(0, (1 - Number(output) / before) * 100),
      })
      row.raw = output
      row.gas += gas
    })
  }
  return paths.filter((row) => row.raw > 0n && row.legs.length === row.route.length)
}
async function snapshot(
  rpc: string,
  size: number,
  signal: AbortSignal,
  fx: Promise<Native | undefined>,
): Promise<PublicBook> {
  const batch = makeBatch(rpc, signal)
  const at = Date.now()
  const [chain, head, tip] = await batch([
    { method: 'eth_chainId', params: [] },
    { method: 'eth_getBlockByNumber', params: ['latest', false] },
    { method: 'eth_maxPriorityFeePerGas', params: [] },
  ])
  check(quantity(chain) === 1n && head && typeof head === 'object', 'Expected Ethereum mainnet')
  const h = head as Record<string, unknown>
  const block = quantity(h.number)
  const tag = '0x' + block.toString(16)
  const blockTime = Number(quantity(h.timestamp)) * 1000
  const baseWei = quantity(h.baseFeePerGas),
    tipWei = quantity(tip)
  check(block > 0n && typeof h.hash === 'string' && /^0x[0-9a-f]{64}$/i.test(h.hash) && baseWei > 0n)
  check(blockTime >= at - 30000 && blockTime <= at + 5000, 'Ethereum head is stale')
  const pairs = await catalogue(rpc, batch, tag, at)
  const pools = await activePools(pairs, batch, tag)
  const exits = pools.filter((p) => p.a === home || p.b === home)
  const primary = exits
    .filter((p) => p.a === 'USDC' || p.b === 'USDC')
    .sort((a, b) => (a.liquidity > b.liquidity ? -1 : a.liquidity === b.liquidity ? 0 : 1))[0]
  const peg = primary ? spot(primary, home) * 10 ** (precision(home) - precision('USDC')) : undefined
  const routes = discover(pools, home).sort((a, b) => a.length - b.length)
  const input = inputRaw(size, precision(home))
  const rate = await fx
  const priced = rate && freshEth(rate.ethAt) ? await quoteRoutes(batch, tag, pools, routes, input) : []
  // Providers differ in EIP-1898 support. Every call uses one explicit block number,
  // and a final canonical hash check discards snapshots spanning a reorg.
  const [canonical] = await batch([{ method: 'eth_getBlockByNumber', params: [tag, false] }])
  check(
    canonical && typeof canonical === 'object' && 'hash' in canonical && canonical.hash === h.hash,
    'Ethereum block changed',
  )
  const now = Date.now()
  check(now - blockTime <= 30000, 'Ethereum head is stale')
  catalogues.set(rpc, {
    pairs,
    expires: catalogues.get(rpc)?.pairs === pairs ? catalogues.get(rpc)!.expires : at + 300000,
    block,
  })
  const data: PublicBook = {
    quotes: [],
    rpc: new URL(rpc).hostname,
    block: block.toString(),
    at,
    blockTime,
    peg,
    baseGwei: Number(baseWei) / 1e9,
    tipGwei: Number(tipWei) / 1e9,
    poolCount: exits.length,
    routeCount: routes.length,
  }
  const notes: string[] = []
  if (!routes.length)
    notes.push(
      exits.length < 2
        ? 'Fewer than two active tGBP pools. A round trip needs one pool to leave tGBP and another to return.'
        : 'No closed tGBP routes in this market.',
    )
  if (!rate || !freshEth(rate.ethAt)) notes.push('No recent ETH/GBP price to convert gas to pounds.')
  else {
    data.ethAt = rate.ethAt
    data.ethGBP = rate.ethGBP
    data.ethSource = rate.ethSource
    if (routes.length && now - at > 5000) notes.push('Quotes expired during refresh.')
    else if (routes.length) {
      if (routes.length > MAX_ROUTES)
        notes.push('Sampled the first ' + MAX_ROUTES + ' routes by hop count.')
      if (priced.length < Math.min(MAX_ROUTES, routes.length)) notes.push('Some swaps failed to quote.')
      const rows = priced
        .map(({ legs, raw, gas }) => {
          // Budget at least the desk's configured estimate. Allow for unusually many tick crossings.
          const standard = 180000n + 95000n * BigInt(legs.length)
          const units = standard > gas + 180000n ? standard : gas + 180000n
          const gasRaw = (units * (baseWei + tipWei) * rate.priceMicro + 999999n) / 1000000n
          const net = raw - input - gasRaw
          const quote: Quote = {
            legs,
            id: legs.map((l) => l.id + '-' + l.from).join('/'),
            at,
            block: data.block,
            peg,
            input: size,
            rawIn: String(input),
            out: value(raw, 18),
            rawOut: String(raw),
            gas: value(gasRaw, 18),
            gasRaw: String(gasRaw),
            net: value(net, 18),
            gross: (100 * Number(raw - input)) / Number(input),
            profitable: net > 0n,
            baseWei: String(baseWei),
            tipWei: String(tipWei),
            nativeGbpMicro: String(rate.priceMicro),
          }
          return { net, quote }
        })
        .sort((a, b) => (a.net > b.net ? -1 : a.net === b.net ? 0 : 1))
      data.quotes = rows.map((row) => row.quote)
    }
  }
  if (notes.length) data.note = notes.join(' ')
  return data
}
export async function publicBook(size: number, signal: AbortSignal): Promise<PublicBook> {
  inputRaw(size, 18)
  signal.throwIfAborted()
  const fx = nativeRate(signal)
  let failure: unknown
  for (const rpc of rpcs) {
    try {
      return await snapshot(rpc, size, AbortSignal.any([signal, AbortSignal.timeout(6500)]), fx)
    } catch (e) {
      signal.throwIfAborted()
      failure = e
    }
  }
  throw Error(
    failure instanceof Error && failure.message === 'Ethereum head is stale'
      ? failure.message
      : 'Public Ethereum data unavailable. No simulated prices substituted.',
  )
}
