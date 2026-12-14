import { canExecute, executeAtomic, getWallet } from 'desk-wallet'
import { useState, useRef, useEffect } from 'react'
import { ios, savePaperRecord } from './ios'
import { publicBook } from './publicPools'
import type { PublicBook } from './publicPools'
import { PaperMarket } from './demo/market'
import { validSize, stale, homes } from './demo/brain'
import type { Home, Quote } from './demo/brain'
import type { LiveInfo } from './order'
export type Receipt = { quote: Quote; hash?: string; public?: boolean }
type Config = { live: LiveInfo | null; customFx: boolean; public: boolean }
export async function connectWallet() {
  if (ios) throw Error('This iPhone beta only supports paper trading.')
  const injected = (window as any).ethereum
  if (!injected) throw Error('Open the local dashboard in a browser with an injected wallet.')
  const [address] = await getWallet(injected).request({ method: 'eth_requestAccounts' })
  if (!address) throw Error('Choose a wallet account.')
  return address as string
}
export const hosted = import.meta.env.MODE === 'hosted'
const local =
  !ios &&
  !hosted &&
  location.protocol === 'http:' &&
  ['localhost', '127.0.0.1'].includes(location.hostname)
export function expiredMarket(book: PublicBook | undefined, now: number) {
  return (
    !book ||
    stale(book, now) ||
    !Number.isFinite(book.blockTime) ||
    book.blockTime > now + 5000 ||
    now - book.blockTime > 30000 ||
    !book.ethAt ||
    book.ethAt > now + 5000 ||
    now - book.ethAt > 60000
  )
}
export function useBook(
  size: number,
  home: Home,
  live: boolean,
  isPublic: boolean,
  account: string,
  onReceipt: (r: Receipt) => void,
) {
  const [markets] = useState(() => new Map(homes.map((h) => [h, new PaperMarket(h)])))
  const [socket, setSocket] = useState<WebSocket>()
  const [config, setConfig] = useState<Config>({
    live: null,
    public: false,
    customFx: !!import.meta.env.VITE_FX_URL,
  })
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [market, setMarket] = useState<PublicBook>()
  const [liveMarket, setLiveMarket] = useState(false)
  const [viaServer, setViaServer] = useState(hosted)
  const [refresh, reload] = useState(0)
  const [origin, setOrigin] = useState('')
  const mode = live ? 'live' : isPublic ? 'public' : 'demo'
  const modeRef = useRef(mode)
  modeRef.current = mode
  const [fault, setFault] = useState(''),
    [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [evalUs, setUs] = useState<number | null>(null)
  const [count, setCount] = useState(0)
  const seq = useRef(0),
    active = useRef(false)
  const walletInProgress = useRef(false)
  const receipt = useRef(onReceipt)
  receipt.current = onReceipt
  const offline = !local
  const direct = isPublic && (!socket || !config.public)
  const state = direct
    ? ios
      ? 'Public quotes'
      : viaServer
        ? 'Hosted quotes'
        : 'Browser RPC'
    : offline
      ? hosted || ios
        ? 'Demo simulator'
        : 'Browser preview'
      : socket
        ? 'Rust connected'
        : 'Rust offline'
  function finish(item?: Receipt, msg = '') {
    active.current = false
    walletInProgress.current = false
    setPending(false)
    setError(msg)
    if (item) {
      receipt.current(item)
      if (ios && !item.hash) void savePaperRecord(item.quote, !!item.public)
    }
  }
  useEffect(() => {
    if (ios || offline) return
    let disposed = false,
      retry: number,
      ws: WebSocket
    const start = () => {
      ws = new WebSocket('ws://localhost:8080/ws')
      ws.onmessage = (event) => {
        if (disposed) return
        let msg
        try {
          msg = JSON.parse(event.data)
        } catch {
          ws.close()
          return
        }
        if (msg.kind === 'hello') {
          setLiveMarket(!!msg.live)
          setConfig((c) => ({ ...c, public: msg.public === true, live: canExecute ? msg.live : null }))
          setSocket(ws)
          setFault('')
          return
        }
        if (msg.seq !== seq.current || msg.seq === 0) return
        if (msg.kind === 'error') {
          finish(undefined, msg.error)
          return
        }
        if ((modeRef.current === 'public') !== !!msg.public) return
        if (msg.kind === 'fault') {
          setFault(msg.error)
          setMarket(undefined)
          setCount(0)
          setQuotes([])
          setUs(null)
          return
        }
        if (msg.kind === 'quotes') {
          setFault('')
          setMarket(msg.public ? msg : undefined)
          setOrigin(msg.public ? 'public' : modeRef.current)
          setQuotes(msg.quotes)
          setUs(msg.eval_us)
          setCount(msg.total)
          if (msg.filled && active.current) finish({ quote: msg.filled })
        }
      }
      ws.onclose = () => {
        if (disposed) return
        setSocket(undefined)
        setLiveMarket(false)
        setConfig((c) => ({ ...c, live: null, public: false }))
        if (modeRef.current !== 'public') {
          setQuotes([])
          setUs(null)
          setFault('Rust offline. Retrying localhost:8080/ws…')
        }
        if (active.current && !walletInProgress.current)
          finish(undefined, 'Paper session ended. Reconnecting…')
        retry = window.setTimeout(start, 2000)
      }
    }
    start()
    return () => {
      disposed = true
      clearTimeout(retry)
      ws?.close()
    }
  }, [offline])
  useEffect(() => {
    const id = ++seq.current
    setError('')
    setQuotes([])
    setFault('')
    setMarket(undefined)
    setCount(0)
    setUs(null)
    if (!validSize(size)) return
    if (direct) {
      const ctl = new AbortController()
      let timer: number
      const update = async () => {
        const start = Date.now()
        let delay = 5000
        if (!document.hidden) {
          try {
            let next: PublicBook | undefined
            if (hosted) {
              try {
                const response = await fetch('/api/market?size=' + size.toFixed(2), {
                  cache: 'no-store',
                  signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(9000)]),
                })
                if (response.ok) next = await response.json()
              } catch {
                // a failed relay can still fall back to read-only public providers.
              }
            }
            const relayed = !!next
            next ??= await publicBook(size, ctl.signal)
            if (ctl.signal.aborted || seq.current !== id) return
            setViaServer(relayed)
            setMarket(next)
            setOrigin('public')
            setCount(next.routeCount)
            setQuotes(next.quotes)
            setFault('')
            delay = next.quotes.length ? 4000 : 12000
          } catch (e) {
            if (ctl.signal.aborted || seq.current !== id) return
            setFault(
              e instanceof TypeError
                ? ios
                  ? 'Public data unavailable. Check your connection or use Demo.'
                  : 'Public quotes unavailable. Check your connection or try a current browser.'
                : (e as Error).message,
            )
            setMarket(undefined)
            setQuotes([])
            setCount(0)
            delay = 20000
          }
        }
        timer = window.setTimeout(update, Math.max(1500, delay + start - Date.now()))
      }
      timer = window.setTimeout(update, 350)
      return () => {
        clearTimeout(timer)
        ctl.abort()
      }
    }
    if (socket?.readyState === 1) {
      socket.send(
        JSON.stringify({
          kind: 'trade_size_gbp',
          seq: id,
          trade_size_gbp: size.toFixed(2),
          home,
          live,
          public: isPublic,
        }),
      )
      return
    }
    if (!offline || live) {
      setFault('Rust offline. Retrying localhost:8080/ws…')
      return
    }
    setOrigin('demo')
    const m = markets.get(home)!
    const update = () => {
      const start = performance.now()
      const rows = m.quotes(size)
      const us = (performance.now() - start) * 1000
      setUs(us > 0 ? us : null)
      setCount(m.routes.length)
      setQuotes(rows)
    }
    update()
    const timer = setInterval(() => {
      for (const paper of markets.values()) paper.advance()
      update()
    }, 250)
    return () => clearInterval(timer)
  }, [size, home, live, socket, markets, offline, direct, isPublic, refresh, mode])
  async function submit(q: Quote, bps: number) {
    if (active.current) return
    try {
      if (
        (ios && live) ||
        fault ||
        stale(q) ||
        Math.round(q.input * 100) !== Math.round(size * 100) ||
        q.legs[0].from !== home ||
        !!q.block !== (live || isPublic) ||
        origin !== mode ||
        (isPublic && (expiredMarket(market, Date.now()) || !market?.quotes.includes(q)))
      )
        throw Error('Wait for a fresh quote.')
      active.current = true
      setPending(true)
      if (isPublic) {
        // Public quotes are read-only records. Only an independently configured live
        // connection can reach executeAtomic, even when the home token is identical.
        finish({ quote: q, public: true })
      } else if (!ios && live) {
        if (!q.profitable || !config.live || !account || socket?.readyState !== 1)
          throw Error('A profitable live quote and wallet are required.')
        walletInProgress.current = true
        const hash = await executeAtomic((window as any).ethereum, account, config.live, q, bps)
        finish({ quote: q, hash })
      } else if (socket?.readyState === 1) {
        socket.send(
          JSON.stringify({ kind: 'fill', seq: seq.current, id: q.id, rawOut: q.rawOut, at: q.at, bps }),
        )
      } else if (offline) {
        const m = markets.get(home)!
        const quote = m.fill(size, q.id, q.at, q.out, bps)
        setQuotes(m.quotes(size))
        finish({ quote })
      } else throw Error('Rust connection unavailable.')
    } catch (e) {
      finish(undefined, (e as Error).message)
    }
  }
  return {
    quotes: quotes.filter(
      (q) =>
        Math.round(q.input * 100) === Math.round(size * 100) &&
        q.legs[0].from === home &&
        !!q.block === (live || isPublic) &&
        mode === origin,
    ),
    state,
    execution: { local, connected: !!socket, liveMarket, walletBuild: canExecute },
    market: isPublic && origin === 'public' ? market : undefined,
    retry: () => reload((n) => n + 1),
    config,
    evalUs,
    count,
    fault,
    error,
    setError,
    pending,
    submit,
  }
}
