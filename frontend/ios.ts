import type { Quote } from './demo/brain.ts'

export const ios = import.meta.env?.MODE === 'ios'

type MarketOptions = RequestInit & { signal: AbortSignal; body?: string; method?: 'GET' | 'POST' }
type Message = { url: string; method: 'GET' | 'POST'; body: string }
type Reply = { status: number; body: string }
type PaperRecord = Pick<Quote, 'input' | 'out' | 'net' | 'gas'> & {
  route: string[]
  block: string
  source: 'demo' | 'public'
}
type Handler<T, R = void> = { postMessage: (message: T) => R }
type Handlers = {
  homebaseData?: Handler<Message, Promise<Reply>>
  homebaseReceipt?: Handler<PaperRecord, void | Promise<void>>
  homebaseHistory?: Handler<Record<string, never>, void | Promise<void>>
}

declare global {
  interface Window {
    webkit?: { messageHandlers?: Handlers }
  }
}

const feeds = new Set([
  'https://forex-api.coin.z.com/public/v1/ticker',
  'https://open.er-api.com/v6/latest/GBP',
  'https://api.exchange.coinbase.com/products/ETH-GBP/ticker',
  'https://api.kraken.com/0/public/Trades?pair=ETHGBP&count=1',
])
const history =
  /^https:\/\/api\.frankfurter\.dev\/v2\/rates\?base=GBP&quotes=USD,EUR,JPY,CHF,IDR,KWD&from=\d{4}-\d{2}-\d{2}$/
const minutes =
  /^https:\/\/forex-api\.coin\.z\.com\/public\/v1\/klines\?symbol=(GBP_USD|GBP_JPY|EUR_GBP|CHF_JPY)&interval=1min&date=\d{8}&priceType=(BID|ASK)$/
const reads = new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_maxPriorityFeePerGas', 'eth_call'])

// swift also verifies every request before sending it. never pass headers or cookies to the bridge.
function allowed({ url, method, body }: Message) {
  if (method === 'GET') return !body && (feeds.has(url) || history.test(url) || minutes.test(url))
  if (
    method !== 'POST' ||
    (url !== 'https://ethereum-rpc.publicnode.com' && url !== 'https://eth.drpc.org')
  )
    return false
  try {
    const jobs = JSON.parse(body)
    return (
      Array.isArray(jobs) &&
      jobs.length > 0 &&
      jobs.length <= 20 &&
      jobs.every((job) => job?.jsonrpc === '2.0' && reads.has(job.method))
    )
  } catch {
    return false
  }
}

export async function nativeMarketRequest(
  handler: Handlers['homebaseData'],
  url: string,
  { signal, method = 'GET', body = '' }: MarketOptions,
) {
  signal.throwIfAborted()
  const message = { url, method, body }
  if (!handler || !allowed(message)) throw Error('Public data unavailable in this build.')
  let abort = () => {}
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    // a late native response must never repopulate a cancelled ticket.
    const reply = await Promise.race([handler.postMessage(message), cancelled])
    signal.throwIfAborted()
    if (!Number.isInteger(reply?.status) || typeof reply.body !== 'string')
      throw Error('Invalid market response.')
    return new Response(reply.body || null, { status: reply.status })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export function marketRequest(url: string, options: MarketOptions): Promise<Response> {
  return ios
    ? nativeMarketRequest(window.webkit?.messageHandlers?.homebaseData, url, options)
    : fetch(url, options)
}

export async function openDeviceHistory() {
  const handler = window.webkit?.messageHandlers?.homebaseHistory
  if (!handler) return false
  try {
    await handler.postMessage({})
    return true
  } catch {
    return false
  }
}

export async function savePaperRecord(q: Quote, isPublic: boolean) {
  try {
    await window.webkit?.messageHandlers?.homebaseReceipt?.postMessage({
      input: q.input,
      out: q.out,
      net: q.net,
      gas: q.gas,
      route: [q.legs[0].from, ...q.legs.map((l) => l.to)],
      block: isPublic ? (q.block ?? '') : '',
      source: isPublic ? 'public' : 'demo',
    })
  } catch {
    // session history remains available if the device cannot save the record.
  }
}
