import { ios, marketRequest } from './ios.ts'
import type { Currency, Point } from './fx.ts'

const hosted = import.meta.env?.MODE === 'hosted'
const minute = 60_000
const day = 1440 * minute
// GMO's YYYYMMDD session begins at 06:00 JST, i.e. 21:00 UTC the previous day.
// https://api.coin.z.com/fxdocs/en/ (GET /public/v1/klines)
const shift = 3 * 60 * minute
const symbols = { USD: 'GBP_USD', JPY: 'GBP_JPY', EUR: 'EUR_GBP', CHF: 'GBP_JPY' } as const
type Pair = (typeof symbols)[keyof typeof symbols] | 'CHF_JPY'
type Book = Map<number, { bid: number; ask: number }>
const cache = new Map<string, { through: number; book: Book }>()

function price(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)))
    return NaN
  const number = Number(value)
  return number > 0 && Number.isFinite(number) ? number : NaN
}

async function closes(
  url: string,
  start: number,
  through: number,
  signal: AbortSignal,
): Promise<Map<number, number>> {
  const response = await marketRequest(url, {
    signal,
    cache: 'no-store',
    credentials: hosted ? 'same-origin' : 'omit',
  })
  if (!response.ok) throw Error('GMO history HTTP ' + response.status)
  const body = await response.json()
  if (body?.status !== 0 || !Array.isArray(body.data)) throw Error('Invalid GMO history')
  const serverTime = body.responsetime === undefined ? through : Date.parse(body.responsetime)
  if (!Number.isFinite(serverTime)) throw Error('Invalid GMO response time')
  const rows = new Map<number, number>()
  for (const row of body.data) {
    const open = row?.openTime
    if (!(typeof open === 'string' && /^\d{13}$/.test(open)) && !Number.isSafeInteger(open)) continue
    const time = Number(open) + minute
    if (time % minute || time <= start || time > through || time > serverTime) continue
    const close = price(row.close)
    if (!Number.isFinite(close)) continue
    if (row.high !== undefined || row.low !== undefined || row.open !== undefined) {
      const low = price(row.low),
        high = price(row.high),
        first = price(row.open)
      if (!(low <= close && close <= high && low <= first && first <= high)) continue
    }
    // Conflicting duplicates make that minute ambiguous.
    rows.set(time, rows.has(time) && rows.get(time) !== close ? NaN : close)
  }
  return rows
}

async function quotes(pair: Pair, start: number, end: number, signal: AbortSignal): Promise<Book> {
  const local =
    !ios &&
    typeof location !== 'undefined' &&
    location.protocol === 'http:' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  const base = local || hosted ? '/gmo-fx' : 'https://forex-api.coin.z.com/public/v1'
  const date = new Date(start + shift).toISOString().slice(0, 10).replaceAll('-', '')
  const url = base + '/klines?symbol=' + pair + '&interval=1min&date=' + date
  const through = Math.min(start + day, end)
  const cached = cache.get(url)
  if (cached?.through === through) return cached.book
  const [bids, asks] = await Promise.all([
    closes(url + '&priceType=BID', start, through, signal),
    closes(url + '&priceType=ASK', start, through, signal),
  ])
  signal.throwIfAborted()
  const book: Book = new Map()
  for (const [time, bid] of bids) {
    const ask = asks.get(time)
    if (ask !== undefined && bid <= ask) book.set(time, { bid, ask })
  }
  // Reuse completed sessions and the current session only up to its last closed minute.
  if (book.size && (cache.get(url)?.through ?? 0) < through) cache.set(url, { through, book })
  return book
}

/** Indicative minute-close midpoints. Leave unavailable markets and missing minutes empty. */
export async function intraday(c: Currency, signal: AbortSignal): Promise<Point[]> {
  signal.throwIfAborted()
  if (c === 'KWD' || c === 'IDR') return []
  const end = Math.floor(Date.now() / minute) * minute
  const begin = end - day
  for (const [key, value] of cache) if (value.through <= begin) cache.delete(key)
  const first = Math.floor((begin + shift) / day) * day - shift
  const sessions = first + day < end ? [first, first + day] : [first]
  const request = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const results = await Promise.allSettled(
    sessions.map(async (start) => {
      const [prices, francs] = await Promise.all([
        quotes(symbols[c], start, end, request),
        c === 'CHF' ? quotes('CHF_JPY', start, end, request) : undefined,
      ])
      const points: Point[] = []
      for (const [time, quote] of prices) {
        if (time <= begin) continue
        let { bid, ask } = quote
        if (c === 'EUR') [bid, ask] = [1 / ask, 1 / bid]
        if (francs) {
          const other = francs.get(time)
          if (!other) continue
          bid /= other.ask
          ask /= other.bid
        }
        const rate = bid + (ask - bid) / 2
        if (Number.isFinite(rate) && rate > 0) points.push({ time, rate })
      }
      return points
    }),
  )
  signal.throwIfAborted()
  const points = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  const failed = results.find((r) => r.status === 'rejected')
  if (!points.length && failed) throw failed.reason
  return points.sort((a, b) => a.time - b.time)
}
