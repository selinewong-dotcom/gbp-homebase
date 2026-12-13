export const homes = ['GBPe', 'tGBP', 'VGBP'] as const
export type Home = (typeof homes)[number]
export type Pair = { id: string; a: string; b: string; venue: string; fee: number } // ppm
export type Pool = Pair & { x: bigint; y: bigint }
export type Edge = { index: number; from: string; to: string }
export type Leg = Pair & { from: string; to: string; amount: number; output: number; impact: number }
export type Quote = {
  id: string
  legs: Leg[]
  input: number
  out: number
  gas: number
  gross: number
  net: number
  at: number
  profitable: boolean
  peg?: number
  block?: string
  rawIn?: string
  gasRaw?: string
  baseWei?: string
  tipWei?: string
  nativeGbpMicro?: string
  rawOut?: string
}
export const decimals: Record<string, number> = {
  GBPe: 6,
  tGBP: 6,
  VGBP: 6,
  USDC: 6,
  USDT: 6,
  EURC: 6,
  DAI: 18,
  WETH: 18,
  WBTC: 8,
  FRAX: 18,
  USDS: 18,
}
export const scale = (n: number) => 10n ** BigInt(n)
export const value = (raw: bigint, d: number) => Number(raw) / 10 ** d
export const validSize = (size: number) =>
  Number.isFinite(size) &&
  size >= 0.01 &&
  size <= 1_000_000 &&
  Math.abs(size * 100 - Math.round(size * 100)) < 1e-6
export function inputRaw(size: number, d: number) {
  if (!validSize(size) || d < 2 || d > 36) throw Error('Invalid GBP amount')
  return BigInt(Math.round(size * 100)) * scale(d - 2)
}

// Raven's topology is independent of the quote size and reserve snapshot.
export function discover(pairs: Pair[], home: string) {
  const adj = new Map<string, Edge[]>(),
    routes: Edge[][] = []
  if (new Set(pairs.map((p) => p.id)).size !== pairs.length) throw Error('Duplicate pool')
  pairs.forEach(({ a, b }, index) => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      if (!adj.has(from)) adj.set(from, [])
      adj.get(from)!.push({ index, from, to })
    }
  })
  function visit(token: string, path: Edge[]) {
    for (const e of adj.get(token) ?? []) {
      if (path.some((p) => p.index === e.index)) continue
      const next = path.concat(e)
      if (e.to === home) {
        if (next.length >= 2) routes.push(next)
      } else if (next.length < 4 && !path.some((p) => p.from === e.to)) visit(e.to, next)
    }
  }
  visit(home, [])
  return routes
}

const PPM = 1_000_000n
export function swap(input: bigint, x: bigint, y: bigint, fee: number) {
  if (input < 0n || x <= 0n || y <= 0n || fee < 0 || fee >= 1e6) throw Error('Invalid pool or amount')
  const paid = input * (PPM - BigInt(fee))
  return (y * paid) / (x * PPM + paid)
}
export const stale = (q: Pick<Quote, 'at'>, now = Date.now()) =>
  !Number.isFinite(q.at) || now - q.at > 5000 || now < q.at - 1000
export function result(legs: Leg[], gas: number, at: number, now = Date.now()): Quote {
  const input = legs[0].amount,
    out = legs.at(-1)!.output
  const net = Number((out - input - gas).toFixed(10))
  return {
    id: legs.map((l) => l.id + '-' + l.from).join('/'),
    legs,
    input,
    out,
    gas,
    net,
    at,
    gross: ((out - input) / input) * 100,
    profitable: net > 0 && !stale({ at }, now),
  }
}
export function price(
  pools: Pool[],
  route: Edge[],
  size: number,
  gas: number,
  at: number,
  apply = false,
  now = Date.now(),
) {
  let raw = inputRaw(size, decimals[route[0].from])
  const legs = route.map(({ index, from, to }) => {
    const p = pools[index],
      { id, venue, fee, a, b } = p
    const forward = from === a
    const [x, y] = forward ? [p.x, p.y] : [p.y, p.x]
    const amount = value(raw, decimals[from])
    const out = swap(raw, x, y, fee)
    const impact =
      (100 * Number(raw * (PPM - BigInt(fee)))) / Number(x * PPM + raw * (PPM - BigInt(fee)))
    if (apply) {
      if (forward) {
        p.x += raw
        p.y -= out
      } else {
        p.y += raw
        p.x -= out
      }
    }
    raw = out
    return { id, venue, fee, a, b, from, to, amount, output: value(raw, decimals[to]), impact }
  })
  return result(legs, gas, at, now)
}
export function minimum(out: bigint, bps: number, floor = 0n) {
  if (!Number.isInteger(bps) || bps < 1 || bps > 500) throw Error('Slippage must be 0.01% to 5%')
  const limit = (out * BigInt(10000 - bps) + 9999n) / 10000n
  return limit > floor ? limit : floor
}
export function gasGBP(units: number, gwei: number, nativeGBP: number) {
  return Math.ceil(units * gwei * 1e-9 * nativeGBP * 1e6) / 1e6
}
