import { discover, price, value, decimals, scale, validSize, stale, minimum } from './brain.ts'
import type { Pool, Home, Quote } from './brain.ts'

// Each market is independent. A tick is 250 milliseconds of the synthetic tape.
// The last two fields are initial dislocation (bp) and liquidity per side (GBP).
type Spec = [string, string, string, number, number, number]
const specs: Spec[] = [
  ['GBP', 'USDC', 'Uniswap', 500, 6, 4_500_000],
  ['USDC', 'EURC', 'Curve', 100, 22, 6_500_000],
  ['EURC', 'GBP', 'SushiSwap', 500, 23, 3_800_000],
  ['GBP', 'WETH', 'Uniswap', 500, 9, 5_200_000],
  ['WETH', 'USDC', 'SushiSwap', 500, 4, 4_400_000],
  ['GBP', 'USDT', 'Curve', 100, 9, 5_400_000],
  ['USDT', 'DAI', 'Uniswap', 100, 13, 5_200_000],
  ['DAI', 'GBP', 'Balancer', 500, 18, 3_000_000],
  ['USDC', 'GBP', 'Balancer', 500, 18, 3_200_000],
  ['GBP', 'WBTC', 'SushiSwap', 3000, 27, 7_600_000],
  ['WBTC', 'USDT', 'Uniswap', 500, 26, 3_000_000],
  ['GBP', 'FRAX', 'Curve', 500, 7, 4_000_000],
  ['FRAX', 'USDS', 'Balancer', 100, 13, 4_700_000],
  ['USDS', 'USDT', 'Curve', 100, 9, 5_800_000],
  ['USDT', 'GBP', 'Uniswap', 500, 3, 1_800_000],
  ['DAI', 'WETH', 'SushiSwap', 10000, -1, 2_000_000],
]
// Mirror the Rust fixtures for the standalone, disconnected preview only.
const perGBP: Record<string, [bigint, bigint]> = {
  GBP: [1n, 1n],
  USDC: [12846n, 10000n],
  EURC: [11734n, 10000n],
  WETH: [1n, 2512n],
  USDT: [12845n, 10000n],
  DAI: [12844n, 10000n],
  WBTC: [1n, 74560n],
  FRAX: [12849n, 10000n],
  USDS: [12845n, 10000n],
}
function reserves(home: Home, i: number, t: number): Pool {
  const [a, b, venue, fee, bias, depth] = specs[i]
  const phase = t / (296 + 24 * i)
  const skew = BigInt(
    Math.round(
      100 * (bias * Math.cos(phase) + 3 * Math.sin(phase * 2.1 + i) + 0.9 * Math.sin(t / 64 + i)),
    ),
  )
  const unit = (s: string) => (s === 'GBP' ? home : s)
  function target(s: string, offset: bigint) {
    const [num, den] = perGBP[s]
    return (BigInt(depth) * num * scale(decimals[unit(s)]) * (2000000n + offset)) / (2000000n * den)
  }
  return {
    id: 'paper-' + i,
    a: unit(a),
    b: unit(b),
    venue,
    fee,
    x: target(a, -skew),
    y: target(b, skew),
  }
}
export class PaperMarket {
  home: Home
  tick = 0
  pools: Pool[]
  routes: ReturnType<typeof discover>
  at: number
  constructor(home: Home = 'GBPe', now = Date.now()) {
    this.home = home
    this.pools = specs.map((_, i) => reserves(home, i, 0))
    this.routes = discover(this.pools, home)
    this.at = now
  }
  advance(now = Date.now()) {
    this.tick++
    this.at = now
    this.pools.forEach((p, i) => {
      const prev = reserves(this.home, i, this.tick - 1),
        next = reserves(this.home, i, this.tick)
      // A fill's perturbation fades as liquidity returns.
      p.x = next.x + ((p.x - prev.x) * 9935n) / 10000n
      p.y = next.y + ((p.y - prev.y) * 9935n) / 10000n
    })
  }
  gas(n: number) {
    const wei = BigInt(Math.trunc(115000000 + 12000000 * Math.sin(this.tick / 136))) + 20000000n
    return Number((BigInt(180000 + 95000 * n) * wei * 2512n + 999999999999n) / 1000000000000n) / 1e6
  }
  quotes(size: number, now = Date.now()) {
    if (!validSize(size)) return []
    const p = this.pools[0]
    const peg = value(p.y, 6) / value(p.x, 6)
    return this.routes
      .map((r) => ({ ...price(this.pools, r, size, this.gas(r.length), this.at, false, now), peg }))
      .sort((a, b) => b.net - a.net)
  }
  fill(size: number, id: string, at: number, quotedOut: number, bps: number, now = Date.now()): Quote {
    if (stale({ at }, now) || stale(this, now)) throw Error('Quote expired. Select a fresh quote.')
    const route = this.routes.find(
      (r) => r.map((e) => this.pools[e.index].id + '-' + e.from).join('/') === id,
    )
    if (!route) throw Error('Unknown route')
    const q = price(this.pools, route, size, this.gas(route.length), this.at)
    if (
      !Number.isFinite(quotedOut) ||
      quotedOut <= 0 ||
      q.legs.some((l) => !l.output) ||
      BigInt(Math.round(q.out * 1e6)) < minimum(BigInt(Math.round(quotedOut * 1e6)), bps)
    )
      throw Error('Price moved past your limit. Try a fresh quote.')
    return price(this.pools, route, size, q.gas, now, true, now)
  }
}
