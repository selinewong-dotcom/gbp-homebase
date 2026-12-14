import page from '../dist/index.html?raw'
import { currencies } from '../frontend/fx.ts'
import { validSize } from '../frontend/demo/brain.ts'
import { publicBook } from '../frontend/publicPools.ts'

const gmo = 'https://forex-api.coin.z.com/public/v1/'
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }

function response(data: unknown, status = 200) {
  return Response.json(data, { status, headers })
}

// only forward the specific public market requests the desk uses, without visitor headers.
function dataSource({ pathname, searchParams: params }: URL) {
  if (pathname === '/gmo-fx/klines') {
    const symbol = params.get('symbol') ?? ''
    const side = params.get('priceType')
    const date = params.get('date') ?? ''
    if (
      params.size !== 4 || !['GBP_USD', 'GBP_JPY', 'EUR_GBP', 'CHF_JPY'].includes(symbol) ||
      params.get('interval') !== '1min' || !/^\d{8}$/.test(date) ||
      (side !== 'BID' && side !== 'ASK')
    ) return
    return gmo + 'klines?symbol=' + symbol + '&interval=1min&date=' + date + '&priceType=' + side
  }
  if (params.size) return
  if (pathname === '/gmo-fx/ticker') return gmo + 'ticker'
  if (pathname === '/api/daily') return 'https://open.er-api.com/v6/latest/GBP'
  if (pathname === '/api/history') {
    const from = new Date(Date.now() - 35 * 86400000).toISOString().slice(0, 10)
    return 'https://api.frankfurter.dev/v2/rates?base=GBP&quotes=' + currencies.join(',') + '&from=' + from
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!['GET', 'HEAD'].includes(request.method)) return response({ error: 'Read only' }, 405)
    if (['/', '/index.html'].includes(url.pathname)) {
      return new Response(request.method === 'HEAD' ? null : page, {
        headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer' },
      })
    }
    if (request.method !== 'GET') return response({ error: 'GET required' }, 405)
    try {
      if (url.pathname === '/api/market') {
        const raw = url.searchParams.get('size') ?? ''
        if (url.searchParams.size !== 1 || !/^\d{1,7}(\.\d{1,2})?$/.test(raw) || !validSize(Number(raw))) {
          return response({ error: 'Invalid GBP amount' }, 400)
        }
        return response(await publicBook(Number(raw), AbortSignal.timeout(8000)))
      }
      const endpoint = dataSource(url)
      if (!endpoint) return response({ error: 'Unknown data source' }, 404)
      const result = await fetch(endpoint, {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(7000),
      })
      if (result.ok) return response(await result.json())
      return response({ error: 'Market feed unavailable' }, result.status === 429 ? 429 : 502)
    } catch {
      return response({ error: 'Market feed unavailable' }, 502)
    }
  },
}
