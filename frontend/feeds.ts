import { currencies } from './fx.ts'
import type { Currency, Point, Rates } from './fx.ts'

export const symbols = ['GBP_USD', 'EUR_GBP', 'GBP_JPY', 'CHF_JPY'] as const
export const dayMs = 86_400_000
export const quoteLife = 30_000
export type Snapshot = Partial<Record<Currency, Point>>
export type Tape = Partial<Rates>
export type Source = 'public' | 'custom' | 'sim'
export type Feeds = {
  source: Source
  ticks: Tape
  daily: Snapshot
  archive: Tape
  loading: boolean
}
export type Rate = Point & { provider: string; kind: 'daily' | 'intraday' | 'demo' | 'stale' }
type Tick = { bid: number; ask: number; time: number; open: boolean }
type Ticker = Partial<Record<(typeof symbols)[number], Tick>>

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
function price(s: unknown) {
  return typeof s === 'string' && /^\d+(\.\d+)?$/.test(s) ? Number(s) : s
}
export function readTickers(body: unknown, now: number, previous: Ticker = {}): Ticker {
  const data = body as { status?: unknown; data?: unknown }
  if (data?.status !== 0 || !Array.isArray(data.data)) throw Error('Invalid GMO ticker response')
  const ticks = { ...previous }
  for (const row of data.data) {
    if (!symbols.includes(row?.symbol)) continue
    const key: (typeof symbols)[number] = row.symbol
    const time =
      typeof row.timestamp === 'string' && row.timestamp.endsWith('Z') ? Date.parse(row.timestamp) : NaN
    if (!positive(time) || time > now + 1000 || time < now - quoteLife || time < (ticks[key]?.time ?? 0))
      continue
    const bid = price(row.bid),
      ask = price(row.ask)
    if (row.status !== 'OPEN' || !positive(bid) || !positive(ask) || bid > ask) {
      ticks[key] = { time, open: false, bid: 0, ask: 0 }
      continue
    }
    ticks[key] = { time, bid, ask, open: true }
  }
  return ticks
}
export function midpoints(ticks: Ticker, now: number): Snapshot {
  const out: Snapshot = {}
  const insert = (c: Currency, a: Tick | undefined, reverse = false, cross?: Tick) => {
    if (!a?.open || a.time > now + 1000 || now - a.time > quoteLife) return
    if (
      cross &&
      (!cross.open ||
        Math.abs(a.time - cross.time) > 5000 ||
        cross.time > now + 1000 ||
        now - cross.time > quoteLife)
    )
      return
    const bid = cross ? a.bid / cross.ask : reverse ? 1 / a.ask : a.bid
    const ask = cross ? a.ask / cross.bid : reverse ? 1 / a.bid : a.ask
    const rate = (bid + ask) / 2
    if (positive(rate)) out[c] = { time: cross ? Math.min(a.time, cross.time) : a.time, rate }
  }
  insert('USD', ticks.GBP_USD)
  insert('JPY', ticks.GBP_JPY)
  insert('EUR', ticks.EUR_GBP, true)
  if (ticks.CHF_JPY) insert('CHF', ticks.GBP_JPY, false, ticks.CHF_JPY)
  return out
}

export function dailyRates(raw: unknown, now: number): Snapshot {
  const data = raw as {
    result: string
    base_code: string
    rates: Record<string, unknown>
    time_last_update_unix: number
  }
  if (
    data?.result !== 'success' ||
    data.base_code !== 'GBP' ||
    data.rates?.GBP !== 1 ||
    !Number.isSafeInteger(data.time_last_update_unix)
  )
    throw Error('Invalid daily GBP reference')
  const time = data.time_last_update_unix * 1000
  if (!positive(time) || time > now + 1000 || time < now - 2 * dayMs)
    throw Error('Outdated daily GBP reference')
  const out: Snapshot = {}
  for (const c of currencies) {
    const rate = data.rates[c]
    if (positive(rate)) out[c] = { rate, time }
  }
  if (!Object.keys(out).length) throw Error('Empty daily GBP reference')
  return out
}

export function referenceHistory(raw: unknown, now: number): Tape {
  if (!Array.isArray(raw)) throw Error('Invalid reference history')
  const out: Tape = {}
  for (const c of currencies) {
    const byTime = new Map<number, Point>()
    for (const row of raw) {
      if (row?.base !== 'GBP' || row.quote !== c) continue
      const date = row.timestamp ?? row.date
      if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d(?:T.*(?:Z|[+-]\d\d:\d\d))?$/.test(date))
        continue
      const time = Date.parse(date),
        rate = price(row.rate)
      if (positive(time) && time <= now && time >= now - 40 * dayMs && positive(rate))
        byTime.set(time, { time, rate })
    }
    if (byTime.size) out[c] = [...byTime.values()].sort((a, b) => a.time - b.time)
  }
  if (!Object.keys(out).length) throw Error('No recent reference rates')
  return out
}

// Keep one point per ten seconds in memory. A missing ticker stops being current immediately.
export function append(tape: Tape, points: Snapshot, now: number): Tape {
  const out: Tape = { ...tape }
  for (const c of currencies) {
    const point = points[c]
    const prev = tape[c] ?? []
    const last = prev.at(-1)
    if (!point) {
      if (last && last.time >= now - quoteLife) out[c] = prev.filter((p) => p.time < now - quoteLife)
      continue
    }
    if (last && point.time <= last.time) continue
    const clean = prev.filter(
      (p) => p.time >= now - dayMs && Math.floor(p.time / 10000) !== Math.floor(point.time / 10000),
    )
    out[c] = [...clean, point]
  }
  return out
}
export function latest(feed: Feeds, c: Currency, now: number): Rate | undefined {
  const tick = feed.ticks[c]?.at(-1),
    daily = feed.daily[c],
    ref = feed.archive[c]?.at(-1)
  if (feed.source === 'custom')
    return (
      ref && {
        ...ref,
        provider: 'Configured FX',
        kind: now - ref.time <= quoteLife ? 'intraday' : 'stale',
      }
    )
  if (tick && now - tick.time <= quoteLife && tick.time <= now + 1000)
    return { ...tick, provider: 'GMO Coin', kind: 'intraday' }
  if (daily && (!ref || daily.time >= ref.time))
    return {
      ...daily,
      provider: 'ExchangeRate-API',
      kind: now - daily.time <= 2 * dayMs ? 'daily' : 'stale',
    }
  if (ref)
    return { ...ref, provider: 'Frankfurter', kind: now - ref.time <= 2 * dayMs ? 'daily' : 'stale' }
  if (tick) return { ...tick, provider: 'GMO Coin', kind: 'stale' }
}
