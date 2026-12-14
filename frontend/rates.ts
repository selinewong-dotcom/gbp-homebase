import { ios, marketRequest } from './ios.ts'
import { useEffect, useState } from 'react'
import { currencies } from './fx'
import { append, dailyRates, dayMs, readTickers, midpoints, referenceHistory, symbols } from './feeds'
import type { Source, Feeds } from './feeds'

const local =
  !ios && location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname)
const hosted = import.meta.env.MODE === 'hosted'
const base = local || hosted ? '/gmo-fx' : 'https://forex-api.coin.z.com/public/v1'
const empty = (source: Source): Feeds => ({
  source,
  ticks: {},
  archive: {},
  daily: {},
  loading: source !== 'sim',
})
const storageKey = 'gbp-homebase:daily:v1'
let nextDaily = 0,
  saved: unknown
async function daily(load: (url: string) => Promise<any>) {
  const now = Date.now()
  if (!saved) {
    try {
      const cache = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
      dailyRates(cache?.data, now)
      if (Number.isFinite(cache.until) && cache.until <= now + 3600000) {
        nextDaily = cache.until
        saved = cache.data
      }
    } catch {
      /* Storage can be unavailable in standalone previews. */
    }
  }
  if (now < nextDaily) return dailyRates(saved, now)
  nextDaily = now + 3600000
  let data, snapshot
  try {
    data = await load(hosted ? '/api/daily' : 'https://open.er-api.com/v6/latest/GBP')
    snapshot = dailyRates(data, Date.now())
  } catch (e) {
    nextDaily = Date.now() + (e instanceof Error && e.message === 'HTTP 429' ? 3600000 : 60000)
    if (saved) return dailyRates(saved, Date.now())
    throw e
  }
  saved = data
  if (Number.isSafeInteger(data.time_next_update_unix) && data.time_next_update_unix * 1000 > now)
    nextDaily = Math.min(nextDaily, data.time_next_update_unix * 1000 + 60000)
  try {
    localStorage.setItem(storageKey, JSON.stringify({ until: nextDaily, data }))
  } catch {}
  return snapshot
}

export function useRates(source: Source) {
  const [feed, setFeed] = useState<Feeds>(() => empty(source))
  useEffect(() => {
    setFeed(empty(source))
    if (source === 'sim') return
    const controller = new AbortController()
    const signal = controller.signal
    const timers: number[] = []
    const load = async (url: string) => {
      const request = new AbortController()
      const timeout = window.setTimeout(() => request.abort(), 8000)
      const abort = () => request.abort()
      signal.addEventListener('abort', abort, { once: true })
      try {
        const response = await marketRequest(url, {
          signal: request.signal,
          cache: 'no-store',
          credentials: hosted ? 'same-origin' : 'omit',
        })
        if (!response.ok) throw Error('HTTP ' + response.status)
        return await response.json()
      } finally {
        signal.removeEventListener('abort', abort)
        clearTimeout(timeout)
      }
    }
    function patch(data: Partial<Feeds>) {
      if (!signal.aborted) setFeed((old) => ({ ...old, ...data }))
    }
    function poll(run: () => Promise<void>, ms: number) {
      const start = async () => {
        // Keep only dated observations on failure. Freshness is checked on every render.
        try {
          await run()
        } catch {}
      }
      timers.push(window.setInterval(start, ms))
      return start()
    }
    const tasks: Promise<void>[] = []
    let socket: WebSocket | undefined
    if (source === 'custom') {
      tasks.push(
        poll(async () => {
          patch({ archive: referenceHistory(await load(import.meta.env.VITE_FX_URL), Date.now()) })
        }, 30000),
      )
    } else {
      let ticks: ReturnType<typeof readTickers> = {}
      const update = (body: unknown) => {
        if (signal.aborted) return
        const now = Date.now()
        ticks = readTickers(body, now, ticks)
        const points = midpoints(ticks, now)
        setFeed((old) => ({ ...old, ticks: append(old.ticks, points, now) }))
      }
      // Some browsers block cross-origin REST from file URLs. Use GMO's public socket in that case.
      function subscribe() {
        if (ios || signal.aborted || socket || local || typeof fetch === 'undefined') return
        const ws = new WebSocket('wss://forex-api.coin.z.com/ws/public/v1')
        socket = ws
        ws.onopen = () =>
          symbols.forEach((symbol, i) => {
            timers.push(
              window.setTimeout(() => {
                if (ws.readyState === 1)
                  ws.send(JSON.stringify({ command: 'subscribe', channel: 'ticker', symbol }))
              }, i * 1100),
            )
          })
        ws.onmessage = (event) => {
          try {
            update({ status: 0, data: [JSON.parse(event.data)] })
          } catch {}
        }
        ws.onclose = () => {
          socket = undefined
        }
      }
      tasks.push(
        poll(async () => {
          try {
            update(await load(base + '/ticker'))
          } catch {
            subscribe()
          }
        }, 10000),
      )
      let nextHistory = 0
      tasks.push(
        poll(async () => {
          if (Date.now() < nextHistory) return
          const from = new Date(Date.now() - 35 * dayMs).toISOString().slice(0, 10)
          const url =
            'https://api.frankfurter.dev/v2/rates?base=GBP&quotes=' +
            currencies.join(',') +
            '&from=' +
            from
          patch({ archive: referenceHistory(await load(hosted ? '/api/history' : url), Date.now()) })
          nextHistory = Date.now() + 3600000
        }, 60000),
      )
      tasks.push(
        poll(async () => {
          try {
            patch({ daily: await daily(load) })
          } catch {
            if (signal.aborted && !saved) nextDaily = 0
          }
        }, 60000),
      )
    }
    void Promise.allSettled(tasks).then(() => patch({ loading: false }))
    return () => {
      controller.abort()
      for (const t of timers) clearInterval(t)
      socket?.close()
    }
  }, [source])
  return feed.source === source ? feed : empty(source)
}
