import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Bell, ArrowRight, X } from 'lucide-react'
import styles from './landing.css?raw'
import { globe } from './globe'
import { ios } from '../ios'

const examples = [
  ['GBP', '🇬🇧', 'United Kingdom', 54, -2, 'USD', 1.28, 1.269, 1.296, 'Slight rise'],
  ['USD', '🇺🇸', 'United States', 38, -98, 'GBP', 0.7813, 0.7716, 0.788, 'Slight dip'],
  ['IDR', '🇮🇩', 'Indonesia', -3, 117, 'IDR', 21240, 20980, 21500, 'Steady'],
  ['JPY', '🇯🇵', 'Japan', 36, 138, 'JPY', 192.45, 190.8, 195.2, 'Slight rise'],
  ['CHF', '🇨🇭', 'Switzerland', 46.8, 8.2, 'CHF', 1.126, 1.115, 1.138, 'Steady'],
  ['KWD', '🇰🇼', 'Kuwait', 29.3, 47.5, 'KWD', 0.394, 0.389, 0.396, 'Slight dip'],
] as const
const fmt = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: 6 })
const storageKey = 'gbp-homebase:preview-targets:v1'
type Targets = Record<string, number>
function readTargets(): Targets {
  try {
    return Object.fromEntries(
      Object.entries(JSON.parse(localStorage.getItem(storageKey) || '{}')).filter(
        ([k, v]) =>
          /^[A-Z]{3} \/ [A-Z]{3}$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v > 0,
      ),
    ) as Targets
  } catch {
    return {}
  }
}
function stars() {
  let seed = 133
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  return Array.from(
    { length: 135 },
    () =>
      'radial-gradient(circle at ' +
      rand() * 100 +
      '% ' +
      rand() * 100 +
      '%,rgba(210,225,255,' +
      (0.12 + rand() * 0.5) +
      ') ' +
      (0.25 + rand() * 0.6) +
      'px,transparent 1.25px)',
  ).join(',')
}
const sky = stars()
type Props = { openDesk: () => void }
// isolate the landing layout from the desk's global and phone styles.
export function Landing(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot>()
  useLayoutEffect(() => {
    const el = host.current!
    setRoot(el.shadowRoot ?? el.attachShadow({ mode: 'open' }))
  }, [])
  return (
    <div ref={host} id="landing">
      {root &&
        createPortal(
          <>
            <style>{styles}</style>
            <Overview {...props} />
          </>,
          root,
        )}
    </div>
  )
}
function Overview({ openDesk }: Props) {
  const [index, setIndex] = useState(0),
    [targets, setTargets] = useState(readTargets),
    [temporary, setTemporary] = useState(false),
    [failed, setFailed] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null),
    pin = useRef<HTMLDivElement>(null),
    world = useRef<ReturnType<typeof globe> | null>(null),
    dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!window.matchMedia || !window.HTMLCanvasElement.prototype.getContext) return
    const instance = globe(canvas.current!, pin.current!, () => setFailed(true))
    world.current = instance
    return () => {
      instance.destroy()
      world.current = null
    }
  }, [])
  const hour = new Date().getHours()
  const [code, , , , , quote, rate, lo, hi, dir] = examples[index]
  const base = code === 'USD' ? 'USD' : 'GBP',
    pair = base + ' / ' + quote
  function select(i: number) {
    const [, , name, y, x] = examples[i]
    setIndex(i)
    world.current?.go(x, y, name)
  }
  function persist(next: Targets) {
    setTargets(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setTemporary(false)
    } catch {
      setTemporary(true)
    }
  }
  function openAlert() {
    input.current!.value = String(targets[pair] ?? hi)
    dialog.current!.showModal()
  }
  const points = [34, 31, 35, 26, 28, 18, 23, 20, 26, 17, 20, 13, 17, 13, 14, 7]
    .map((v, k) =>
      [k * 8, dir === 'Slight rise' ? v : dir === 'Slight dip' ? 42 - v : v + 1.7 * k].join(','),
    )
    .join(' ')
  return (
    <>
      <div id="stars" style={{ backgroundImage: sky }} />
      <header>
        <button className="brandLink" onClick={openDesk} aria-label="Open GBP Homebase dashboard">
          <b>
            <svg
              width="30"
              height="30"
              viewBox="0 0 30 30"
              fill="none"
              stroke="#beafff"
              strokeWidth="1.8"
            >
              <circle cx="15" cy="15" r="11" />
              <ellipse cx="15" cy="15" rx="15" ry="5" transform="rotate(-35 15 15)" />
              <circle cx="24" cy="6" r="3" fill="#beafff" />
            </svg>
            GBP Homebase
          </b>
        </button>
        <button onClick={openAlert}>
          <Bell size={16} />
          Rate alerts
        </button>
      </header>
      <main>
        <aside>
          <div className="intro">
            <h1 className={hour >= 12 && hour < 18 ? 'afternoon' : undefined}>
              Good {hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}, <br />
              <em>Seline.</em>
            </h1>
            <p>Which currency are you watching?</p>
            <nav aria-label="Currency outlook">
              {examples.map(([currency, flag], i) => (
                <button key={currency} aria-pressed={index === i} onClick={() => select(i)}>
                  <span aria-hidden>{flag}</span>Check {currency}
                </button>
              ))}
            </nav>
          </div>
          <section>
            <div aria-live="polite">
              <div className="forecast" key={pair}>
                <div className="row">
                  <span>{pair}</span>
                  <small>7-day outlook · Demo</small>
                </div>
                <div className="row">
                  <div>
                    <strong>
                      {fmt(rate)} <small>{quote}</small>
                    </strong>
                    <i>{dir} expected</i>
                  </div>
                  <svg width="120" height="44" viewBox="0 0 120 44" aria-hidden>
                    <path d="M0 36H120" stroke="#424958" strokeDasharray="3 5" />
                    <polyline
                      points={points}
                      stroke="#91e6c8"
                      strokeWidth="2.2"
                      fill="none"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <p>
                  Projected range of {fmt(lo)}–{fmt(hi)} {quote} per{' '}
                  {base === 'GBP' ? 'pound' : 'US dollar'}.
                </p>
              </div>
            </div>
            <button id="add" onClick={openAlert}>
              ＋ Set a rate alert
            </button>
          </section>
        </aside>
        <article>
          <canvas ref={canvas} aria-label="Earth. Select a currency to centre its country." />
          <div ref={pin} id="pin">
            <span />
          </div>
          {failed && <p>Globe unavailable</p>}
        </article>
      </main>
      <footer>
        <span>Simulated forecasts</span>
        <button className="deskLink" onClick={openDesk}>
          Open dashboard <ArrowRight size={15} />
        </button>
        {!ios && (
          <a
            href="https://github.com/mrdoob/three.js/tree/dev/examples/textures/planets"
            target="_blank"
            rel="noopener"
          >
            Earth textures ↗
          </a>
        )}
      </footer>
      <dialog ref={dialog} aria-label="Rate alerts">
        <div className="row">
          <b>Rate alerts</b>
          <button className="close" onClick={() => dialog.current?.close()} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <p>
          Demo only. Targets are saved {temporary ? 'for this session' : 'on this device'}. No live
          monitoring or notifications.
        </p>
        <div id="list" aria-live="polite">
          {Object.entries(targets).map(([k, v]) => (
            <p className="row" key={k}>
              {k} ≥ {fmt(v)}
              <button
                onClick={() => {
                  const next = { ...targets }
                  delete next[k]
                  persist(next)
                }}
              >
                Remove
              </button>
            </p>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            persist({ ...targets, [pair]: input.current!.valueAsNumber })
          }}
        >
          <label htmlFor="target">When {pair} reaches or exceeds</label>
          <input ref={input} id="target" type="number" required min="0.000001" step="any" />
          <button id="save">Save target</button>
        </form>
      </dialog>
    </>
  )
}
