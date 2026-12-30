import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  ArrowRight,
  Check,
  ChevronDown,
  Clock3,
  FlaskConical,
  Cpu,
  History,
  Info,
  Layers3,
  Play,
  Radio,
  Settings2,
  SlidersHorizontal,
  Wallet,
  X,
  Waypoints,
  ShieldCheck,
} from 'lucide-react'
import { homes, validSize, stale } from './demo/brain'
import type { Quote, Home } from './demo/brain'
import { Market, clock, gbp, sign, tone, pct } from './Market'
import { Token, Path } from './Tokens'
import { useBook, expiredMarket, connectWallet, hosted } from './desk'
import { useRates } from './rates'
import { latest } from './feeds'
import { currencies } from './fx'
import type { Receipt } from './desk'
import { ios, openDeviceHistory } from './ios'
import './style.css'
import { Landing } from './landing/Landing'

if (ios) document.documentElement.classList.add('ios')

function money(n: number) {
  return sign(n) + gbp(n, Math.abs(n) > 0 && Math.abs(n) < 0.01 ? 5 : 2)
}
const nice = (v: number) =>
  v.toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: v < 0.1 ? 8 : v < 10 ? 6 : 4,
  })
function Brand({ onHome }: { onHome: () => void }) {
  return (
    <button className="brand" onClick={onHome} aria-label="Back to globe">
      <svg viewBox="0 0 34 30" width="33" height="30" aria-hidden>
        <path fill="#1681dc" d="M1 27V16L11 6v11z" />
        <path fill="#39a7ff" d="M12 27V13L22 3v14z" />
        <path fill="#86d3ff" d="M23 23V10L33 0v13z" />
      </svg>
      <h1>
        GBP <span>Homebase</span>
      </h1>
    </button>
  )
}
function Slippage({ amount, bps }: { amount: number; bps: number }) {
  // Freeze the example while the dialog is open so the amounts remain readable.
  const [example] = useState(() => ({ out: Math.round(amount * 100) / 100, pct: (bps || 10) / 100 }))
  const less = (example.out * example.pct) / 100
  const digits = less < 0.01 ? 6 : 2
  return (
    <>
      <h2>
        <Info />
        Max slippage
      </h2>
      <p>This is how much less than the quoted amount you’re willing to accept if the price changes.</p>
      <div className="slip-example">
        <strong>Example at {example.pct}%</strong>
        <div className="between">
          Quoted amount <strong>{gbp(example.out)}</strong>
        </div>
        <div className="between">
          Maximum drop <strong>≈ {gbp(less, digits)}</strong>
        </div>
        <div className="between">
          Minimum you’d accept <strong>≈ {gbp(example.out - less, digits)}</strong>
        </div>
      </div>
      <p>The quote already includes swap fees and the effect of your trade on the price.</p>
      <p>If you’d get less than your minimum, the swap stops.</p>
      {ios ? (
        <p>This beta simulates trades only. No tokens move and no gas is charged.</p>
      ) : (
        <p>
          In Live mode, you must also get back more than you put in plus the estimated network fee
          (gas). Even a failed swap can cost gas.
        </p>
      )}
    </>
  )
}
function Breakdown({
  q,
  bps,
  expired,
  live,
}: {
  q: Quote
  bps: number
  expired: boolean
  live: boolean
}) {
  return (
    <div className="breakdown">
      <div className="between">
        <h3>Route breakdown</h3>
        <span className="chip">
          {q.legs.length} hops · {pct(q.gross, 3)} gross
        </span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Swap</th>
              <th>Venue</th>
              <th>Fee</th>
              <th>Impact</th>
              <th>Input</th>
              <th>Output</th>
            </tr>
          </thead>
          <tbody>
            {q.legs.map((l) => (
              <tr key={l.id}>
                <td>
                  <div className="pair">
                    <Token s={l.from} />
                    <ArrowRight className="arr" />
                    <Token s={l.to} />
                  </div>
                </td>
                <td>{l.venue}</td>
                <td data-field="Fee">{(l.fee / 1e4).toFixed(2)}%</td>
                <td data-field="Impact">{l.impact.toFixed(3)}%</td>
                <td data-field="In">{nice(l.amount)}</td>
                <td data-field="Out">{nice(l.output)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="summary">
        <div>
          Quoted output<b>{gbp(q.out)}</b>
        </div>
        <div>
          Est. gas<b>{gbp(q.gas)}</b>
        </div>
        <div>
          Est. net PnL<b className={tone(q.net)}>{money(q.net)}</b>
        </div>
      </div>
      <div className="fine between">
        <span>
          {bps
            ? 'Min. output ' + gbp(Math.max(live ? q.input + q.gas : 0, q.out * (1 - bps / 10000)))
            : 'Set slippage'}
        </span>
        <span className={expired ? 'loss' : ''}>
          {expired ? 'Stale quote' : q.block ? 'Block ' + q.block : 'Quoted ' + clock(q.at) + ' UTC'}
        </span>
      </div>
    </div>
  )
}
function Desk({ onHome }: { onHome: () => void }) {
  const [epoch] = useState(Date.now),
    [now, time] = useState(Date.now)
  const [home, setHome] = useState<Home>('tGBP'),
    [amount, setAmount] = useState('1000'),
    [focus, setFocus] = useState(false)
  const [slip, setSlip] = useState('0.1'),
    [custom, setCustom] = useState('0.2')
  const [demo, setDemo] = useState(false)
  const [customRates, setCustomRates] = useState(false)
  const [selected, select] = useState(''),
    [wantsLive, setLive] = useState(false),
    [account, setAccount] = useState('')
  const live = !ios && wantsLive
  const [modal, show] = useState(''),
    [log, setLog] = useState<Receipt[]>([]),
    [page, setPage] = useState('Dashboard')
  const [filter, setFilter] = useState(0),
    [profitableOnly, only] = useState(false),
    [filters, toggle] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const size = Number(amount),
    valid = validSize(size)
  const tolerance = Number(slip === 'Custom' ? custom : slip)
  const bps =
    tolerance >= 0.01 && tolerance <= 5 && Math.abs(tolerance * 100 - Math.round(tolerance * 100)) < 1e-6
      ? Math.round(tolerance * 100)
      : 0
  const isPublic = !live && !demo
  const book = useBook(size, home, live, isPublic, account, (r) => {
    setLog((old) => [r, ...old])
    show('receipt')
  })
  const { quotes, config, fault, pending, execution } = book
  const market = book.market
  const fx = useRates(demo ? 'sim' : customRates && config.customFx ? 'custom' : 'public')
  const expired = (q: Quote) => stale(q, now) || (isPublic && expiredMarket(market, now))
  const fresh = (q: Quote) => q.profitable && q.net > 0 && !expired(q) && !fault
  const peg = isPublic
    ? market && !stale(market, now) && now - market.blockTime <= 30000
      ? market.peg
      : undefined
    : quotes[0] && !expired(quotes[0])
      ? quotes[0].peg
      : undefined
  function dataMode(sim: boolean) {
    if (pending || live || demo === sim) return
    setDemo(sim)
    setHome(sim ? 'GBPe' : 'tGBP')
    select('')
    setFilter(0)
    only(false)
  }
  const winners = quotes.filter(fresh)
  const rows = quotes.filter(
    (q) => (!filter || q.legs.length === filter) && (!profitableOnly || fresh(q)),
  )
  const quote = selected ? rows.find((q) => q.id === selected) : rows[0]
  const connected = book.state === 'Rust connected'
  useEffect(() => {
    const id = setInterval(() => time(Date.now()), 500)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    if (modal) dialog.current?.showModal()
    else dialog.current?.close()
  }, [modal])
  async function wallet() {
    try {
      const addr = await connectWallet()
      setAccount(addr)
      show('')
    } catch (e) {
      book.setError((e as Error).message)
      show('error')
    }
  }
  function chooseMode(mode: boolean) {
    if (mode === live || pending) return
    if (mode && !config?.live) {
      show('live')
      return
    }
    setDemo(false)
    setHome(mode ? (config!.live!.home as Home) : 'tGBP')
    select('')
    setLive(mode)
  }
  const choose = (q: Quote) => {
    select(q.id)
    if (window.innerWidth <= 980)
      document.querySelector('.execution')?.scrollIntoView({ behavior: 'smooth' })
  }
  const noQuote =
    selected && quotes.length && !quote
      ? 'Selected route unavailable. Select a new route.'
      : quotes.length && !rows.length
        ? 'No matching routes. Change the filters.'
        : !valid
          ? 'Enter £0.01 to £1,000,000 with up to two decimals.'
          : fault ||
            market?.note ||
            (market
              ? 'No complete route at this size.'
              : isPublic
                ? 'Checking tGBP liquidity on Ethereum…'
                : 'Waiting for quotes…')
  const receipt = log[0]
  const marketSwitch = !live && (
    <div className="choices pool-switch" role="group" aria-label="Market data">
      <button disabled={pending} aria-pressed={isPublic} onClick={() => dataMode(false)}>
        Public data
      </button>
      <button disabled={pending} aria-pressed={demo} onClick={() => dataMode(true)}>
        Demo
      </button>
    </div>
  )
  return (
    <>
      <header>
        <div className="bar">
          <Brand onHome={onHome} />
          {ios && page === 'Dashboard' ? (
            <nav>
              {marketSwitch}
              <button
                className="device-history"
                onClick={async () => {
                  if (!(await openDeviceHistory())) setPage('History')
                }}
              >
                <History size={17} />
                History
              </button>
            </nav>
          ) : (
            <nav>
              {['Dashboard', 'History'].map((p) => (
                <button key={p} aria-pressed={page === p} onClick={() => setPage(p)}>
                  {p}
                  {p === 'History' && log.length > 0 && <small>{log.length}</small>}
                </button>
              ))}
            </nav>
          )}
          <div className="tools">
            <span className="engine-state">
              <i
                className={
                  book.fault ||
                  book.state === 'Rust offline' ||
                  (isPublic && (!market || stale(market, now)))
                    ? 'off'
                    : ''
                }
              />
              {book.state}
            </span>
            <span className="utc">
              <Clock3 size={15} />
              {clock(now)} UTC
            </span>
            {ios ? (
              <button className="paper-info" onClick={() => show('live')}>
                <FlaskConical size={15} />
                Paper only
              </button>
            ) : (
              <div className="modes">
                <button aria-pressed={!live} disabled={pending} onClick={() => chooseMode(false)}>
                  <FlaskConical />
                  Paper
                </button>
                <button aria-pressed={live} disabled={pending} onClick={() => chooseMode(true)}>
                  <Radio />
                  Live
                </button>
              </div>
            )}
            {!ios && config.live && (
              <button
                aria-label={account ? 'Wallet details' : 'Connect wallet'}
                className="wallet"
                disabled={pending}
                onClick={() => (account ? show('wallet') : wallet())}
              >
                <Wallet size={17} />
                <span>{account ? account.slice(0, 6) + '…' + account.slice(-4) : 'Connect wallet'}</span>
              </button>
            )}
            <button className="icon" aria-label="Desk settings" onClick={() => show('settings')}>
              <Settings2 />
            </button>
          </div>
        </div>
      </header>
      {page === 'Dashboard' ? (
        <main>
          <Market
            now={now}
            epoch={epoch}
            home={home}
            peg={peg}
            feed={fx}
            open={() => show('settings')}
          />
          <section className="panel execution">
            <div className="head">
              <h2>
                <Waypoints />
                {ios ? 'Paper trade' : 'Atomic execution'}
              </h2>
              {ios ? (
                <button
                  className="route-shortcut"
                  onClick={() => document.querySelector('.feed')?.scrollIntoView()}
                >
                  View routes ({rows.length})
                </button>
              ) : (
                <span className={'badge ' + (live ? 'warn' : '')}>
                  <span />
                  {live ? 'Live · chain ' + config?.live?.chainId : 'Paper mode'}
                </span>
              )}
            </div>
            <div className="exec-body">
              <div className="ticket">
                <label htmlFor="amount">Trade size (GBP)</label>
                <div className="amount">
                  <b>£</b>
                  <input
                    id="amount"
                    inputMode="decimal"
                    disabled={pending}
                    value={
                      focus || !valid
                        ? amount
                        : size.toLocaleString('en-GB', { maximumFractionDigits: 2 })
                    }
                    onFocus={() => setFocus(true)}
                    onBlur={() => setFocus(false)}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[,£ ]/g, '')
                      if (/^\d{0,8}(\.\d{0,2})?$/.test(v)) setAmount(v)
                    }}
                  />
                  <div className="home">
                    <Token s={home} />
                    <ChevronDown size={14} />
                    <select
                      aria-label="Home token"
                      disabled={!demo || pending}
                      value={home}
                      onChange={(e) => {
                        setHome(e.target.value as Home)
                        select('')
                      }}
                    >
                      {homes.map((h) => (
                        <option key={h}>{h}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="choices sizes">
                  {[100, 1000, 5000].map((v) => (
                    <button
                      key={v}
                      disabled={pending}
                      aria-pressed={size === v}
                      onClick={() => setAmount(String(v))}
                    >
                      {gbp(v, 0)}
                    </button>
                  ))}
                </div>
                <div className="slip-label">
                  Max slippage{' '}
                  <button onClick={() => show('slippage')} aria-label="About slippage">
                    <Info size={14} />
                  </button>
                </div>
                <div className="choices">
                  {['0.05', '0.1', '0.5', 'Custom'].map((v) => (
                    <button
                      key={v}
                      disabled={pending}
                      aria-pressed={slip === v}
                      onClick={() => setSlip(v)}
                    >
                      {v === 'Custom' ? v : v + '%'}
                    </button>
                  ))}
                </div>
                {slip === 'Custom' && (
                  <label className="custom">
                    Custom %
                    <input
                      aria-label="Custom slippage"
                      type="number"
                      inputMode="decimal"
                      min=".01"
                      max="5"
                      step=".01"
                      value={custom}
                      disabled={pending}
                      onChange={(e) => setCustom(e.target.value)}
                    />
                  </label>
                )}
                {!bps && <small className="loss">Use 0.01% to 5% in 0.01% steps.</small>}
                <button
                  className="primary"
                  disabled={
                    pending || !quote || !bps || expired(quote) || !!fault || (live && !fresh(quote))
                  }
                  onClick={() => (!ios && live && !account ? wallet() : quote && book.submit(quote, bps))}
                >
                  {live ? <ShieldCheck size={18} /> : <Play size={16} fill="currentColor" />}
                  {pending
                    ? 'Checking…'
                    : !ios && live
                      ? account
                        ? 'Execute Atomic Hop'
                        : 'Connect wallet'
                      : 'Simulate Atomic Hop'}
                </button>
              </div>
              {quote ? (
                <Breakdown q={quote} bps={bps} expired={expired(quote)} live={live} />
              ) : (
                <p className="placeholder">{noQuote}</p>
              )}
            </div>
            {book.error && modal !== 'error' && (
              <p className="notice loss" role="alert">
                {book.error}
              </p>
            )}
          </section>
          <aside className="panel feed">
            <div className="head">
              <h2>
                <Activity />
                Profitable hops <span className="count">{winners.length}</span>
              </h2>
              <button
                aria-label="Filter routes"
                className={'icon ' + (filters || filter || profitableOnly ? 'active' : '')}
                aria-expanded={filters}
                onClick={() => toggle(!filters)}
              >
                <SlidersHorizontal />
              </button>
            </div>
            {!ios && marketSwitch}
            {demo && (
              <div className="pool-info">
                <strong>Simulated market</strong>
                <p>Prices, pools and gas are generated for practice. Profits are fictional.</p>
              </div>
            )}
            {isPublic && (
              <div className="pool-info">
                <div className="between">
                  <strong>Ethereum · Uniswap v3</strong>
                  <button onClick={book.retry} disabled={!valid}>
                    Refresh
                  </button>
                </div>
                {market ? (
                  <>
                    <div className="between">
                      <a
                        href={'https://etherscan.io/block/' + market.block}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Block {market.block}
                      </a>
                      <span className={now - market.blockTime > 30000 ? 'loss' : ''}>
                        {clock(market.blockTime)} UTC
                      </span>
                    </div>
                    <div className="between">
                      <span>{market.poolCount} tGBP {market.poolCount === 1 ? 'pool' : 'pools'}</span>
                      <span title="Base fee plus estimated priority fee">
                        {(market.baseGwei + market.tipGwei).toPrecision(4)} gwei
                      </span>
                    </div>
                    {!!market.ethGBP && !!market.ethAt && (
                      <div className="between">
                        <span>{market.ethSource} ETH/GBP</span>
                        <span className={now - market.ethAt > 60000 ? 'loss' : ''}>
                          {gbp(market.ethGBP)} · {clock(market.ethAt)}
                        </span>
                      </div>
                    )}
                    <div className="between">
                      <span>{market.rpc}</span>
                      <span className={quotes.length && expiredMarket(market, now) ? 'loss' : ''}>
                        {quotes.length > 0 && expiredMarket(market, now) ? 'Expired' : 'Checked ' + clock(market.at)}
                      </span>
                    </div>
                    {market.note && quotes.length > 0 && <p>{market.note}</p>}
                  </>
                ) : (
                  <p>Read-only quotes for tGBP. No wallet needed.</p>
                )}
                <p>Estimates assume 1 tGBP = £1 and 1 USDC = $1.</p>
                <button onClick={() => show('settings')}>View data sources</button>
              </div>
            )}
            {filters && (
              <div className="filters">
                <div className="choices">
                  {[0, 2, 3, 4].map((n) => (
                    <button
                      key={n}
                      aria-pressed={n === filter}
                      onClick={() => {
                        setFilter(n)
                        select('')
                      }}
                    >
                      {n ? n + ' hops' : 'All'}
                    </button>
                  ))}
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={profitableOnly}
                    onChange={(e) => {
                      only(e.target.checked)
                      select('')
                    }}
                  />{' '}
                  Profitable only
                </label>
              </div>
            )}
            <div className="feed-sub between">
              <span>
                Input <b>{valid ? gbp(size, size % 1 ? 2 : 0) : '£0'}</b>
              </span>
              <span
                className="speed"
                title="Time to evaluate and rank routes, excluding transport and rendering"
              >
                <Cpu size={14} />
                {connected || (ios && !isPublic) ? 'Eval' : isPublic ? 'RPC' : 'Preview'}{' '}
                {book.evalUs == null
                  ? isPublic
                    ? market
                      ? '· read only'
                      : '· waiting'
                    : 'n/a'
                  : (book.evalUs < 100 ? book.evalUs.toFixed(1) : Math.round(book.evalUs)) + ' µs'}
              </span>
            </div>
            <div className="feed-cols">
              <span>Route / Gross edge</span>
              <span>Net PnL ▾</span>
            </div>

            <div className="feed-body">
              {rows.length ? (
                rows.map((q, rank) => (
                  <button
                    key={q.id}
                    aria-pressed={quote?.id === q.id}
                    onClick={() => choose(q)}
                    className={'row hops-' + q.legs.length}
                  >
                    <span className="between">
                      <span className="route-name">
                        <small>{String(rank + 1).padStart(2, '0')}</small>
                        <span>
                          {q.legs[0].from}
                          {q.legs.map((l) => (
                            <span key={l.id}>
                              <ArrowRight size={12} />
                              {l.to}
                            </span>
                          ))}
                        </span>
                      </span>
                      <b className={'pnl ' + (expired(q) ? 'loss' : tone(q.net))}>
                        {expired(q) ? 'Stale' : money(q.net)}
                      </b>
                    </span>
                    <span className="between details">
                      <span>
                        <span className={tone(q.gross)}>{pct(q.gross, 3)}</span> gross <em>·</em>{' '}
                        {clock(q.at)} <em>·</em> {q.legs.length} hops
                      </span>
                      <span>
                        {fresh(q)
                          ? '≈ ' + gbp(q.input + q.net)
                          : expired(q)
                            ? 'Expired'
                            : fault
                              ? 'Unavailable'
                              : q.net === 0
                                ? 'Break-even'
                                : 'Negative net'}
                      </span>
                    </span>
                  </button>
                ))
              ) : (
                <p className="placeholder">
                  {quotes.length ? 'No matching routes. Change the filters or trade size.' : noQuote}
                </p>
              )}
            </div>
            <div className="feed-foot between">
              <span>
                <Layers3 size={15} />
                {rows.length} of {book.count} routes
              </span>
              <span>{live ? 'V3 pools' : isPublic ? 'Public · paper' : 'Simulated pools'}</span>
            </div>
          </aside>
          <section className="panel blotter">
            <div className="head">
              <h2>
                <History />
                Trade blotter
              </h2>
              <button onClick={() => setPage('History')}>Session history ({log.length})</button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time (UTC)</th>
                    <th>Route</th>
                    <th>Status</th>
                    <th>Trade size</th>
                    <th>Output</th>
                    <th>Gas</th>
                    <th>Net PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {log.slice(0, 4).map(({ quote: q, hash, public: paper }, i) => (
                    <tr key={i}>
                      <td>{clock(q.at)}</td>
                      <td>
                        <Path q={q} />
                      </td>
                      <td>{hash ? 'Submitted' : paper ? 'Public estimate' : 'Demo'}</td>
                      <td data-field="In">{gbp(q.input)}</td>
                      <td data-field="Out">{gbp(q.out)}</td>
                      <td data-field="Gas">{gbp(q.gas)}</td>
                      <td data-field="Net" className={tone(q.net)}>
                        {hash || paper ? 'Est. ' : ''}
                        {money(q.net)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!log.length && <p className="empty-log">No trades this session</p>}
          </section>
        </main>
      ) : (
        <section className="panel history">
          <div className="head">
            <h2>
              <History />
              Session history
            </h2>
            <span>{log.length} records</span>
          </div>
          {log.length ? (
            log.map(({ quote: q, hash, public: paper }, i) => (
              <div className="record" key={i}>
                <span>
                  {clock(q.at)} UTC · {hash ? 'Submitted' : paper ? 'Public estimate' : 'Demo'}
                </span>
                <Path q={q} />
                <span>{gbp(q.input)} input</span>
                <b className={tone(q.net)}>
                  {hash || paper ? 'Est. ' : ''}
                  {money(q.net)}
                </b>
                {hash && <code>{hash}</code>}
              </div>
            ))
          ) : (
            <div className="placeholder">No hops yet. Simulate a route to see its results here.</div>
          )}
        </section>
      )}
      <footer className="between">
        <span>
          <Radio size={15} />
          {book.state} ·{' '}
          {live ? 'Uniswap v3' : isPublic ? 'Public pools · paper only' : 'Simulated pools'}
        </span>
        <span>
          {fx.source === 'public' ? (
            <a target="_blank" rel="noreferrer" href="https://www.exchangerate-api.com">
              Rates By Exchange Rate API
            </a>
          ) : demo ? (
            'Simulated FX'
          ) : (
            'Configured FX'
          )}{' '}
          · UTC
        </span>
      </footer>
      <dialog
        ref={dialog}
        onCancel={() => show('')}
        onClick={(e) => {
          if (e.target === dialog.current) show('')
        }}
      >
        <section>
          <button className="icon close" aria-label="Close" onClick={() => show('')}>
            <X />
          </button>
          {modal === 'receipt' && receipt && (
            <>
              <h2>
                <Check />
                {receipt.hash ? 'Transaction submitted' : 'Hop simulated'}
              </h2>
              <Path q={receipt.quote} />
              <p>
                {gbp(receipt.quote.input)} in · {gbp(receipt.quote.out)} out · {gbp(receipt.quote.gas)}{' '}
                gas
              </p>
              <div className="between">
                {receipt.hash || receipt.public ? 'Estimated' : 'Simulated'} net PnL
                <b className={tone(receipt.quote.net)}>{money(receipt.quote.net)}</b>
              </div>
              {receipt.hash ? (
                <p>
                  Check confirmation in your wallet. <code>{receipt.hash}</code>
                </p>
              ) : (
                <p>
                  {receipt.public
                    ? 'Paper estimate from Ethereum block ' + receipt.quote.block + '. No funds moved.'
                    : 'Paper reserves updated. No funds moved.'}
                </p>
              )}
              <button className="primary" onClick={() => show('')}>
                Back to dashboard
              </button>
            </>
          )}
          {ios && modal === 'live' && (
            <>
              <h2>
                <FlaskConical /> Paper trading only
              </h2>
              <p>
                This iPhone beta cannot connect a wallet or send trades. Live execution is unavailable.
              </p>
              <p>
                <strong>Public data</strong> uses market prices. A simulation records an estimate. It
                costs nothing.
              </p>
              <p>
                <strong>Demo</strong> creates practice prices on your phone, even offline. Simulating a
                trade changes those prices.
              </p>
              <button className="primary" onClick={() => show('')}>
                Back to dashboard
              </button>
            </>
          )}
          {!ios && modal === 'live' && (
            <>
              <h2>
                <Radio />
                Live mode unavailable
              </h2>
              <p>Public data lets you check prices. Live mode lets you send a real trade.</p>
              {!execution.local ? (
                <p>
                  {hosted ? 'This hosted app' : 'This standalone preview'} is read-only. It can show
                  market prices and simulate trades without access to your wallet or your local Rust service.
                </p>
              ) : (
                <>
                  {!execution.connected ? (
                    <p>The dashboard cannot reach the Rust engine. Start it with <code>npm run engine</code>.</p>
                  ) : !execution.liveMarket && (
                    <p>
                      The Rust engine is connected, but has no live market configured. It needs a
                      verified pool and router configuration (<code>LIVE_CONFIG</code>) and an
                      Ethereum connection (<code>RPC_URL</code>).
                    </p>
                  )}
                  {!execution.walletBuild && (
                    <p>
                      This build cannot send transactions. The local dashboard needs the <code>viem</code> wallet library and a restart or rebuild.
                    </p>
                  )}
                </>
              )}
              <p>Connecting a wallet alone won’t enable Live. An empty route list is a separate market check.</p>
              <button className="primary" onClick={() => show('')}>
                Stay in paper mode
              </button>
            </>
          )}
          {!ios && modal === 'wallet' && (
            <>
              <h2>Wallet</h2>
              <p>{account}</p>
              <button
                className="primary"
                onClick={() => {
                  setAccount('')
                  show('')
                }}
              >
                Disconnect from desk
              </button>
            </>
          )}
          {!ios && modal === 'error' && (
            <>
              <h2>Wallet connection</h2>
              <p>{book.error}</p>
              <button
                className="primary"
                onClick={() => {
                  book.setError('')
                  show('')
                }}
              >
                Close
              </button>
            </>
          )}
          {modal === 'slippage' && (
            <Slippage
              amount={quote && !expired(quote) && quote.out >= 0.01 ? quote.out : 1010}
              bps={bps}
            />
          )}
          {modal === 'settings' && (
            <>
              <h2>
                <Settings2 />
                Desk settings
              </h2>
              <h3>GBP reference rates</h3>
              {demo && <p>Demo generates the FX chart and rates on this device.</p>}
              {!live && (
                <button className="source between" disabled={pending} onClick={() => dataMode(true)}>
                  Demo · simulated FX and pools {demo && <Check size={16} />}
                </button>
              )}
              <button
                className="source between"
                disabled={pending}
                onClick={() => {
                  dataMode(false)
                  setCustomRates(false)
                }}
              >
                {live ? 'Public FX' : 'Public FX and pools'}{' '}
                {fx.source === 'public' && <Check size={16} />}
              </button>
              {config.customFx && (
                <button
                  className="source between"
                  disabled={pending}
                  onClick={() => {
                    dataMode(false)
                    setCustomRates(true)
                  }}
                >
                  Configured FX feed {fx.source === 'custom' && <Check size={16} />}
                </button>
              )}
              {!demo && (
                <div className="source-table">
                  {currencies.map((c) => {
                    const spot = latest(fx, c, now)
                    return (
                      <div key={c} className="between">
                        <b>{c}</b>
                        <span>{spot ? spot.provider + ' · ' + spot.kind : 'Unavailable'}</span>
                        <time>
                          {spot
                            ? new Date(spot.time).toISOString().slice(5, 19).replace('T', ' ')
                            : 'N/A'}
                        </time>
                      </div>
                    )
                  })}
                </div>
              )}
              {fx.source === 'public' && (
                <p>
                  Times in UTC. GMO Coin supplies intraday prices. EUR uses the inverse EUR/GBP rate
                  and CHF uses two yen pairs. ExchangeRate-API and Frankfurter provide daily rates,
                  including IDR and KWD. The FX chart does not set swap prices.
                </p>
              )}
              <h3>Swap prices and gas</h3>
              {demo ? (
                <p>
                  Demo generates 16 pools, simulated fees and gas. The venue names are examples.
                  No market API supplies these returns.
                </p>
              ) : live ? (
                <p>The local Rust engine reads the configured Uniswap v3 pools and gas feed.</p>
              ) : (
                <>
                  <p>
                    {connected
                      ? 'The Rust engine checks two tGBP/USDC pools on Uniswap v3 via PublicNode.'
                      : 'The app checks Uniswap v3 on Ethereum via PublicNode or dRPC. It looks for tGBP routes through USDC, EURC, USDT and WETH.'}
                    {' '}A round trip needs two different pools with enough liquidity to leave tGBP and return.
                  </p>
                  <p>
                    Ethereum supplies gas fees. {connected ? 'Coinbase converts' : 'Coinbase or Kraken converts'} the
                    ETH cost to pounds. Quotes expire after five seconds.
                  </p>
                  {market && (
                    <p>Block {market.block} · {market.rpc} · {clock(market.blockTime)} UTC</p>
                  )}
                </>
              )}
              <h3>{home} peg</h3>
              <p>
                {peg
                  ? peg.toFixed(6) +
                    ' USDC per ' +
                    home +
                    ' in the ' +
                    (demo ? 'simulated' : 'Uniswap v3') +
                    ' pool. The spread needs a current GBP/USD rate and assumes 1 USDC = $1.'
                  : 'No current USDC pool price.'}
              </p>
              <h3>{book.state}</h3>
              <p>
                {config?.live
                  ? 'Chain ' + config.live.chainId + ' · ' + config.live.router
                  : 'Paper trading only. Each GBP token is valued at £1.'}
              </p>
            </>
          )}
        </section>
      </dialog>
    </>
  )
}
function App() {
  const [landing, setLanding] = useState(location.hash !== '#desk')
  const [visited, setVisited] = useState(!landing)
  function navigate(home: boolean) {
    if (!home) setVisited(true)
    setLanding(home)
    document.documentElement.scrollTop = 0
  }
  return (
    <>
      {landing && <Landing openDesk={() => navigate(false)} />}
      {visited && <div hidden={landing}><Desk onHome={() => navigate(true)} /></div>}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
