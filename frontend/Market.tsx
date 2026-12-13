import { memo, useState, useMemo, useLayoutEffect, useEffect, useRef } from 'react'
import {
  ChartCandlestick,
  ChartLine,
  ChevronDown,
  Maximize2,
  Minimize2,
  Activity,
  TrendingUp,
} from 'lucide-react'
import { currencies, frames, format, history, digits, direction } from './fx'
import type { Currency, Frame, Point } from './fx'
import { intraday } from './intraday'
import { latest, dayMs } from './feeds'
import type { Feeds, Rate, Tape } from './feeds'
import './market.css'

export const gbp = (n: number, places = 2) =>
  '£' +
  Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: places, maximumFractionDigits: places })
export const sign = (n: number) => (n < 0 ? '−' : n > 0 ? '+' : '')
export const pct = (n: number, d = 2) => sign(n) + Math.abs(n).toFixed(d) + '%'
export const tone = (n: number) => (n < 0 ? 'loss' : n > 0 ? 'gain' : 'muted')
export const clock = (t: number) => new Date(t).toISOString().slice(11, 19)
const flags = {
  USD: (
    <>
      <rect width="24" height="24" fill="#fff" />
      {Array.from({ length: 7 }, (_, i) => (
        <path key={i} d={'M0 ' + (i * 3.6 + 0.85) + 'h24'} stroke="#ed455b" strokeWidth="1.8" />
      ))}
      <path d="M0 0h12v12H0" fill="#3759a9" />
      {[4, 7, 10].flatMap((x) =>
        [3, 6, 9].map((y) => <circle key={x + '-' + y} cx={x} cy={y} r=".65" fill="#fff" />),
      )}
    </>
  ),
  EUR: (
    <>
      <rect width="24" height="24" fill="#2254bd" />
      {Array.from({ length: 12 }, (_, i) => (
        <circle
          key={i}
          transform={'rotate(' + i * 30 + ' 12 12)'}
          cx="12"
          cy="5"
          r="1.05"
          fill="#ffdb38"
        />
      ))}
    </>
  ),
  IDR: (
    <>
      <rect width="24" height="24" fill="#fff" />
      <rect width="24" height="12" fill="#f54450" />
    </>
  ),
  JPY: (
    <>
      <rect width="24" height="24" fill="#fff" />
      <circle cx="12" cy="12" r="5.6" fill="#d82046" />
    </>
  ),
  CHF: (
    <>
      <rect width="24" height="24" fill="#eb3943" />
      <path d="M12 5v14M5 12h14" stroke="white" strokeWidth="4" />
    </>
  ),
  KWD: (
    <>
      <rect width="24" height="24" fill="#fff" />
      <rect width="24" height="8" fill="#22ad69" />
      <rect y="16" width="24" height="8" fill="#e24350" />
      <path d="M0 0l8 8v8l-8 8" fill="#151923" />
    </>
  ),
}
function Flag({ c }: { c: Currency }) {
  return (
    <svg
      className="fx-flag"
      width="20"
      height="14"
      viewBox="0 0 24 24"
      preserveAspectRatio="none"
      aria-hidden
    >
      {flags[c]}
    </svg>
  )
}

type Bar = { start: number; end: number; open: number; high: number; low: number; close: number }
const intervals = { '1H': 300, '24H': 900, '7D': 3600, '30D': 21600 }
const intervalLabels = { '1H': '5m', '24H': '15m', '7D': '1h', '30D': '6h' }
const day = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })
const stamp = (time: number) => day.format(time) + ' ' + clock(time).slice(0, 5)
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

// Bucket real observations. Never infer intra-day highs or lows from a daily reference.
function aggregate(points: Point[], interval: number) {
  const bars: Bar[] = []
  for (const { time, rate } of points) {
    const start = Math.floor(time / interval) * interval
    const bar = bars.at(-1)
    if (!bar || bar.start !== start) {
      const open = rate
      bars.push({
        start,
        end: time,
        open,
        high: Math.max(open, rate),
        low: Math.min(open, rate),
        close: rate,
      })
    } else {
      bar.high = Math.max(bar.high, rate)
      bar.low = Math.min(bar.low, rate)
      bar.close = rate
      bar.end = time
    }
  }
  return bars
}
type Series = { points: Point[]; c: Currency; frame: Frame; candles: boolean }
const Plot = memo(function Plot({ points, c, frame, candles }: Series) {
  const box = useRef<HTMLDivElement>(null)
  const [{ width, height }, resize] = useState({ width: 800, height: 275 })
  const [cursor, hover] = useState<{ index: number; y?: number }>()
  useLayoutEffect(() => {
    const el = box.current!
    function update() {
      const b = el.getBoundingClientRect()
      if (b.width && b.height) resize({ width: Math.round(b.width), height: Math.round(b.height) })
    }
    const ro = new ResizeObserver(update)
    ro.observe(el)
    update()
    return () => ro.disconnect()
  }, [])
  const plot = useMemo(() => {
    const right = c === 'IDR' ? 84 : 75
    const w = width - right,
      h = height - 24
    const first = points[0].time,
      last = points.at(-1)!
    const before = last.time - first
    const bars = aggregate(points, candles ? intervals[frame] * 1000 : 1)
    const rate = (n: number) => format(c, n, digits(c))
    const min = bars.reduce((a, b) => Math.min(a, b.low), Infinity)
    const max = bars.reduce((a, b) => Math.max(a, b.high), -Infinity)
    const range = Math.max(max - min, 12 * 10 ** -digits(c))
    const high = (max + min) / 2 + range * 0.6,
      low = high - range * 1.2
    const y = (price: number) => (h * (high - price)) / (high - low)
    const span = w - 16
    const dx = span / Math.max(bars.length, before / (intervals[frame] * 1000))
    const pos = (t: number) => 6 + span * clamp((t - first) / Math.max(before, 1), 0, 1)
    const x = (idx: number) => pos(bars[idx].end)
    const present = y(last.rate)
    const latest = bars.at(-1)!
    const color =
      latest.close >= (candles ? latest.open : (bars.at(-2)?.close ?? latest.open))
        ? 'var(--up)'
        : 'var(--down)'
    const rawStep = (range * 1.2) / Math.max(3, h / 39)
    const base = 10 ** Math.floor(Math.log10(rawStep))
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find((n) => n * base >= rawStep)! * base
    const horizontal = []
    for (let p = Math.ceil(low / step) * step; p < high; p += step) {
      const top = Math.round(y(p))
      horizontal.push(
        <g key={p}>
          <path d={'M0 ' + top + 'H' + w} />
          {Math.abs(present - top) > 16 && top > 10 && top < h - 8 && (
            <text x={w + right / 2} y={top + 4}>
              {rate(p)}
            </text>
          )}
        </g>,
      )
    }
    const days = frame === '7D' || frame === '30D'
    const count = Math.max(2, Math.floor(w / (days ? 84 : 72)))
    const spacing =
      ([1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440, 2880, 4320, 7200, 14400].find(
        (n) => n * 60000 >= Math.max(days ? 86400000 : 0, before / count),
      ) ?? 14400) * 60000
    const vertical = []
    for (let t = Math.ceil(first / spacing) * spacing; t <= last.time; t += spacing) {
      const left = Math.round(pos(t))
      vertical.push(
        <g key={t}>
          <path d={'M' + left + ' 0V' + h} />
          {left > 24 && left < w - 24 && (
            <text x={left} y={h + 16}>
              {days ? day.format(t) : clock(t).slice(0, 5)}
            </text>
          )}
        </g>,
      )
    }
    const body = Math.max(1, Math.floor(dx * 0.68))
    const layer = candles ? (
      <g className="fx-candles" shapeRendering="crispEdges">
        {bars.map((bar, i) => {
          const mid = Math.round(x(i))
          const col = bar.close >= bar.open ? 'var(--up)' : 'var(--down)'
          const top = Math.round(y(bar.high)),
            bottom = Math.round(y(bar.low))
          const start = Math.round(y(bar.open)),
            end = Math.round(y(bar.close))
          return (
            <g key={bar.start} fill={col}>
              <path d={'M' + (mid + 0.5) + ' ' + top + 'V' + bottom} stroke={col} strokeWidth="1" />
              <rect
                x={mid - Math.floor(body / 2)}
                y={Math.min(start, end)}
                width={body}
                height={Math.max(1, Math.abs(end - start))}
              />
            </g>
          )
        })}
      </g>
    ) : (
      <polyline
        className="fx-trace"
        fill="none"
        stroke="var(--blue)"
        strokeWidth="1.7"
        strokeLinejoin="round"
        points={bars.map((b, i) => x(i) + ',' + y(b.close)).join(' ')}
      />
    )
    const baseLayer = (
      <>
        <g className="fx-grid">
          {horizontal}
          {vertical}
          <path d={'M0 ' + h + 'H' + w + 'V0'} />
        </g>
        {layer}
        <path d={'M0 ' + present + 'H' + w} stroke={color} strokeOpacity=".82" strokeDasharray="4 3" />
        <rect x={w} y={present - 10} width={right} height="20" fill={color} />
        <text className="fx-last" x={w + right / 2} y={present + 4}>
          {rate(last.rate)}
        </text>
        <text x={w + right / 2} y={h + 16}>
          UTC
        </text>
      </>
    )
    return { bars, w, h, x, y, rate, present, baseLayer, right, high, low }
  }, [candles, c, points, width, height, frame])
  const { bars, x, y, w, h, rate, baseLayer, right, high, low, present } = plot
  const index = clamp(cursor?.index ?? bars.length - 1, 0, bars.length - 1)
  const current = bars[index]
  const left = x(index),
    top = clamp(cursor?.y ?? y(current.close), 10, h - 10)
  const labelX = clamp(left, 60, w - 60)
  const caption = candles
    ? ([
        ['O', current.open],
        ['H', current.high],
        ['L', current.low],
        ['C', current.close],
      ] as const)
    : ([['Rate', current.close]] as const)
  return (
    <div className="fx-plot">
      <div className="fx-ohlc">
        <span>{candles ? intervalLabels[frame] + ' bars' : 'Line'}</span>
        {caption.map(([name, v]) => (
          <span key={name}>
            {name}{' '}
            <b className={name === 'C' ? tone(current.close - current.open) : undefined}>{rate(v)}</b>
          </span>
        ))}
        <span className="fx-stamp">{stamp(current.end)} UTC</span>
      </div>
      <div
        className="fx-canvas"
        ref={box}
        tabIndex={0}
        role="group"
        aria-label={'GBP/' + c + ' ' + frame + ' chart. Use left and right arrow keys to inspect rates.'}
        onBlur={() => hover(undefined)}
        onPointerLeave={() => hover(undefined)}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect()
          const local = event.clientX - bounds.left
          if (local > w || event.clientY - bounds.top > h) {
            hover(undefined)
            return
          }
          let a = 0,
            b = bars.length - 1
          while (a < b) {
            const mid = (a + b) >> 1
            if (local < (x(mid) + x(mid + 1)) / 2) b = mid
            else a = mid + 1
          }
          hover({ index: a, y: event.clientY - bounds.top })
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            hover({ index: clamp(index + (event.key === 'ArrowRight' ? 1 : -1), 0, bars.length - 1) })
          } else if (event.key === 'Escape') hover(undefined)
        }}
      >
        <svg
          className="fx-chart"
          width="100%"
          height="100%"
          viewBox={'0 0 ' + width + ' ' + height}
          preserveAspectRatio="none"
          role="img"
          aria-label={
            stamp(current.end) + ' UTC ' + caption.map(([n, v]) => n + ' ' + rate(v)).join(' ')
          }
        >
          {baseLayer}
          {cursor && (
            <>
              <path
                d={'M' + left + ' 0V' + h + ' M0 ' + top + 'H' + w}
                stroke="#9aafc1"
                strokeDasharray="3 3"
              />
              <circle cx={left} cy={y(current.close)} r="3" stroke="white" fill="#228ace" />
              <rect x={labelX - 59} y={h + 1} width="118" height="22" fill="#334453" />
              <text className="fx-value" x={labelX} y={h + 16}>
                {stamp(current.end)}
              </text>
              {Math.abs(top - present) > 20 && (
                <>
                  <rect x={w} y={top - 10} height="20" width={right} fill="#334453" />
                  <text className="fx-value" x={w + right / 2} y={top + 4}>
                    {rate(high - ((high - low) * top) / h)}
                  </text>
                </>
              )}
            </>
          )}
        </svg>
      </div>
    </div>
  )
})

type MarketProps = {
  now: number
  epoch: number
  home: string
  peg?: number
  feed: Feeds
  open: () => void
}
function sourceLabel(spot: Rate | undefined, loading: boolean, short = false) {
  if (!spot) return loading ? 'Loading…' : 'Unavailable'
  if (spot.kind === 'demo') return 'Simulated FX'
  const daily = spot.kind === 'daily'
  const kind =
    spot.kind === 'stale' ? 'Stale' : daily ? 'Daily' : spot.provider === 'GMO Coin' ? 'Mid' : 'Rate'
  const provider = short ? '' : spot.provider + ' · '
  const time = short
    ? daily || spot.kind === 'stale'
      ? day.format(spot.time)
      : clock(spot.time)
    : spot.provider === 'Frankfurter'
      ? day.format(spot.time)
      : day.format(spot.time) + ' ' + clock(spot.time) + ' UTC'
  return provider + kind + ' · ' + time
}
export function Market({ now, epoch, home, peg, feed, open }: MarketProps) {
  const demo = feed.source === 'sim'
  const [c, change] = useState<Currency>('USD'),
    [frame, setFrame] = useState<Frame>(demo ? '24H' : '7D')
  const [candles, setCandles] = useState(true),
    [expanded, expand] = useState(false),
    [model, setModel] = useState(false)
  const [minutes, setMinutes] = useState<Tape>({})
  const [loadingBars, setLoadingBars] = useState(false)
  const short = frame === '1H' || frame === '24H'
  const noMinutes = feed.source === 'public' && (c === 'IDR' || c === 'KWD')
  useEffect(() => {
    setFrame(demo ? '24H' : '7D')
  }, [demo])
  useEffect(() => {
    if (feed.source !== 'public' || !short || noMinutes) {
      setLoadingBars(false)
      return
    }
    const ctl = new AbortController()
    setLoadingBars(true)
    const load = async () => {
      try {
        const points = await intraday(c, ctl.signal)
        if (!ctl.signal.aborted && points.length) setMinutes((old) => ({ ...old, [c]: points }))
      } catch {
      } finally {
        if (!ctl.signal.aborted) setLoadingBars(false)
      }
    }
    void load()
    const id = setInterval(load, 60000)
    return () => {
      ctl.abort()
      clearInterval(id)
    }
  }, [c, feed.source, short, noMinutes])
  useEffect(() => {
    if (!expanded) return
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') expand(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [expanded])
  // Keep completed bars fixed when the current simulated quote moves.
  const tick = epoch + Math.floor((now - epoch) / 2000) * 2000
  const step = (frames[frame] * 1000) / 480
  const anchor = epoch + Math.floor((tick - epoch) / step) * step
  const asOf = demo ? tick : Math.floor(now / 1000) * 1000
  const series = useMemo(
    () =>
      currencies.map((k) => {
        if (demo) {
          const pts = history(k, frame, anchor, epoch)
          if (tick !== anchor) pts.push(history(k, frame, tick, epoch).at(-1)!)
          const spot: Rate = { ...pts.at(-1)!, provider: 'Demo', kind: 'demo' }
          return { k, pts, spot, delta: 100 * (spot.rate / pts[0].rate - 1) }
        }
        const spot = latest(feed, k, asOf)
        const isTicker = short && feed.source === 'public'
        const historyPoints = isTicker ? (minutes[k] ?? []) : (feed.archive[k] ?? [])
        const bucket = frames[frame] * 1000
        const first =
          isTicker || feed.source === 'custom'
            ? asOf - bucket
            : Math.floor(asOf / dayMs) * dayMs - bucket
        // Daily series stays separate from intraday quotes. Missing observations are never generated.
        let pts = historyPoints.filter((p) => p.time >= first)
        if (isTicker) {
          const end = pts.at(-1)?.time ?? first
          pts = pts.concat((feed.ticks[k] ?? []).filter((p) => p.time > end))
        }
        const duration = pts.length ? pts.at(-1)!.time - pts[0].time : 0
        const covered =
          duration >= bucket - (short ? 120000 : dayMs) &&
          pts.length > 1 &&
          (!short ||
            (asOf - pts.at(-1)!.time < 120000 &&
              pts.every((p, i) => !i || p.time - pts[i - 1].time <= 180000)))
        const delta = covered ? 100 * (pts.at(-1)!.rate / pts[0].rate - 1) : undefined
        return { k, pts, spot, delta }
      }),
    [minutes, feed, frame, short, demo, epoch, tick, asOf, anchor],
  )
  const { pts, spot, delta } = series[currencies.indexOf(c)]
  const usd = series[0].spot
  const spread = peg && usd && (demo || usd.kind === 'intraday') ? 100 * (peg / usd.rate - 1) : null
  const canCandle =
    pts.length >= 40 &&
    pts.at(-1)!.time - pts[0].time >= intervals[frame] * 1000 &&
    (demo || feed.source !== 'public' || short)
  const stats = useMemo(
    () => direction(demo ? history(c, '1H', tick, epoch) : pts),
    [demo, pts, c, tick, epoch],
  )
  const chartSource = demo
    ? 'Simulation'
    : feed.source === 'custom'
      ? 'Configured history'
      : short
        ? 'GMO Coin · sampled midpoints'
        : 'Frankfurter · daily rates'
  return (
    <section className={'panel fx' + (expanded ? ' fx-expanded' : '')}>
      <div className="fx-header">
        <h2>FX watchlist</h2>
        <button className="fx-source" onClick={open}>
          <Activity size={14} />
          {sourceLabel(spot, feed.loading)}
          <ChevronDown size={12} />
        </button>
        <button className="fx-peg" onClick={open} title="USDC pool spot relative to GBP/USD">
          {home} peg{' '}
          <b className={spread === null ? 'muted' : tone(spread)}>
            {spread === null ? 'N/A' : pct(spread, 3)}
          </b>
        </button>
      </div>
      <div className="fx-strip">
        {series.map(({ k, spot, delta }) => (
          <button
            key={k}
            title={sourceLabel(spot, feed.loading)}
            className="currency"
            onClick={() => change(k)}
            aria-pressed={k === c}
          >
            <span className="fx-symbol">
              <Flag c={k} />
              GBP/{k}
            </span>
            <span className="fx-prices">
              <strong>
                {spot ? format(k, spot.rate, k === 'IDR' ? 0 : k === 'JPY' ? 2 : 4) : 'N/A'}
              </strong>
              {delta !== undefined && (
                <span className={tone(delta)} title={chartSource + ' change'}>
                  {pct(delta)}
                </span>
              )}
            </span>
            {!demo && (
              <small className={'asof ' + (spot?.kind === 'stale' ? 'loss' : '')}>
                {sourceLabel(spot, feed.loading, true)}
              </small>
            )}
          </button>
        ))}
      </div>
      <div className="fx-tools">
        <div className="fx-pair">
          <b>GBP/{c}</b>
          <strong className="big">{spot ? format(c, spot.rate) : 'N/A'}</strong>
          {delta !== undefined && (
            <span className={tone(delta)} title={chartSource + ' change'}>
              {pct(delta)}
            </span>
          )}
        </div>
        <div className="fx-options">
          {(Object.keys(frames) as Frame[]).map((f) => (
            <button key={f} onClick={() => setFrame(f)} aria-pressed={frame === f}>
              {f}
            </button>
          ))}
          <i />
          <button
            title={canCandle ? 'Candlestick chart' : 'More intraday samples needed for candles'}
            aria-label="Candlestick chart"
            disabled={!canCandle}
            aria-pressed={candles && canCandle}
            onClick={() => setCandles(true)}
          >
            <ChartCandlestick size={17} />
          </button>
          <button
            aria-label="Line chart"
            title="Line chart"
            aria-pressed={!candles || !canCandle}
            onClick={() => setCandles(false)}
          >
            <ChartLine size={16} />
          </button>
          <i />
          <button
            aria-label={expanded ? 'Restore chart' : 'Expand chart'}
            title={expanded ? 'Restore chart' : 'Expand chart'}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </div>
      {!demo && (
        <div className="series-source">
          {chartSource}
          {pts.length > 1 &&
            (delta === undefined ? ' · Partial history' : ' · % change uses this chart')}{' '}
          {pts.length > 1 &&
            ' · Through ' + (short ? stamp(pts.at(-1)!.time) + ' UTC' : day.format(pts.at(-1)!.time))}
        </div>
      )}
      {pts.length > 1 ? (
        <Plot key={c + frame} points={pts} c={c} frame={frame} candles={canCandle && candles} />
      ) : (
        <div className="fx-empty">
          {noMinutes && short
            ? 'Daily rates only. Select 7D or 30D.'
            : feed.loading || loadingBars
              ? 'Loading FX history…'
              : short
                ? 'No intraday history yet. Try 7D or 30D.'
                : 'Daily history unavailable. No prices were generated.'}
        </div>
      )}
      <div className="fx-foot">
        <span>
          High{' '}
          <b>
            {pts.length > 1
              ? format(
                  c,
                  pts.reduce((v, p) => Math.max(v, p.rate), 0),
                )
              : 'N/A'}
          </b>
        </span>
        <span>
          Low{' '}
          <b>
            {pts.length > 1
              ? format(
                  c,
                  pts.reduce((v, p) => Math.min(v, p.rate), Infinity),
                )
              : 'N/A'}
          </b>
        </span>
        <button aria-expanded={model} onClick={() => setModel(!model)}>
          <TrendingUp size={14} />
          Direction model
          <ChevronDown size={13} />
        </button>
      </div>
      {model && (
        <div className="fx-model">
          <b>Market Desk</b> ·{' '}
          {stats.ready
            ? ['Up', 'Flat', 'Down']
                .map((n, i) => n + ' ' + (stats.probabilities[i] * 100).toFixed(1) + '%')
                .join(' / ')
            : 'Collecting observations'}
          <p>
            First-order Markov estimate from {stats.samples} matching transitions in{' '}
            {demo ? 'simulated minute samples' : chartSource}. Flat includes changes within ±0.05%.
            Excluded from profit calculations.
          </p>
        </div>
      )}
    </section>
  )
}
