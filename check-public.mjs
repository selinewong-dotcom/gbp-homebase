// A read-only smoke check. Nothing here imports a wallet or sends a transaction.
import { dailyRates, readTickers, midpoints, referenceHistory, dayMs } from './frontend/feeds.ts'
import { intraday } from './frontend/intraday.ts'
import { currencies } from './frontend/fx.ts'
import { publicBook } from './frontend/publicPools.ts'

const signal = AbortSignal.timeout(15000)
async function json(url) {
  const res = await fetch(url, { signal, cache: 'no-store' })
  if (!res.ok) throw Error('HTTP ' + res.status)
  return res.json()
}
function stamp(t) {
  return new Date(t).toISOString()
}
async function check(name, load) {
  try {
    console.log(name, await load())
  } catch (e) {
    console.error(name, 'unavailable', e.cause?.code ?? e.message)
    process.exitCode = 1
  }
}
await Promise.all([
  check('GMO Coin', async () => {
    const raw = await json('https://forex-api.coin.z.com/public/v1/ticker')
    const now = Date.now()
    const rows = midpoints(readTickers(raw, now), now)
    if (!rows.USD) throw Error('No fresh open GBP/USD quote. The market may be closed.')
    return Object.entries(rows).map(([code, r]) => [code, r.rate, stamp(r.time)])
  }),
  check('ExchangeRate-API', async () => {
    const raw = await json('https://open.er-api.com/v6/latest/GBP')
    const rows = dailyRates(raw, Date.now())
    if (currencies.some((c) => !rows[c])) throw Error('Incomplete daily reference')
    return [stamp(rows.USD.time), currencies.join(', ')]
  }),
  check('Frankfurter', async () => {
    const from = stamp(Date.now() - 35 * dayMs).slice(0, 10)
    const raw = await json(
      'https://api.frankfurter.dev/v2/rates?base=GBP&quotes=' + currencies.join(',') + '&from=' + from,
    )
    const rows = referenceHistory(raw, Date.now())
    return Object.entries(rows).map(([code, r]) => [code, r.length, stamp(r.at(-1).time)])
  }),
  check('GMO minute history', async () => {
    const points = await intraday('USD', signal)
    return points.length
      ? [points.length, stamp(points.at(-1).time)]
      : 'No completed candles in the last day'
  }),
  check('Ethereum', async () => {
    const book = await publicBook(1000, signal)
    return [
      book.rpc,
      'block ' + book.block,
      stamp(book.blockTime),
      book.poolCount + ' active tGBP pools',
      book.quotes.length + ' priced routes',
      book.ethAt ? book.ethSource + ' ' + stamp(book.ethAt) : 'Missing ETH/GBP',
      book.note ?? '',
    ]
  }),
])
