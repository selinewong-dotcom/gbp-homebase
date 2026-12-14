# GBP Homebase 2.2

GBP Homebase combines Raven's route search with Market Desk's FX monitor. It opens in **Paper** mode using **Public data**. You can check market prices without a wallet, API key or funded account.

## iphone beta

the [iphone project and testflight guide](ios/README.md) cover building and signing the paper-only app. run `npm run test:ios` from the repository root on macos after installing dependencies.

## Try the dashboard

requires Node.js 24/newer

```sh
npm ci
npm run build
```

to build 

and run both on separate terminals to start app

```sh
npm run engine
npm run dev
```


Open `dist/index.html` in a current browser. The standalone build is paper only. An internet connection is needed for public data. If the browser blocks requests from a local file, use the local setup below. Missing prices stay unavailable. To use the deterministic simulator, choose **Demo** in the route panel.

1. Select a currency. The source above the watchlist shows the provider and observation time in UTC. Open **Desk settings** for all six timestamps. The chart has a separate source and date. The percentage change uses the chart's first and last observations when the period is covered.
2. In **Public data**, enter a size in nominal pounds of tGBP. Choose a route to see each leg, fee, price impact, estimated gas and net return. The Ethereum block link opens the matching explorer record. An empty list can mean the market lacks enough liquidity to complete a cycle.
3. **Simulate Atomic Hop** records a public quote in the session history. It changes no pool balances and sends no transaction. Quotes expire after five seconds. A positive estimate does not prove a trade will execute.
4. **Demo** switches both FX and pools to simulated data. Choose GBPe, tGBP or VGBP, then compare £100, £1,000 and £5,000. Demo fills affect the simulated reserves for that session. Reconnecting resets the Rust demo. Reloading clears the history.

### What max slippage means

Suppose you expect £1,010 back. At 0.1% slippage, the most you would accept losing from that quote is £1.01. If the return falls below £1,008.99, the swap stops. The quote already includes pool fees and the price change caused by your trade.

Live swaps must also return more than the starting amount plus the estimated network fee (gas). The higher minimum applies. A failed transaction can still cost gas.

## Public data and freshness

| Data | Source | How the desk uses it |
| --- | --- | --- |
| GBP/USD, GBP/JPY | [GMO Coin FX](https://forex-api.coin.z.com/public/v1/ticker) | Midpoint of an open bid and ask. Polled every 10 seconds. Quotes older than 30 seconds are excluded from the current price. |
| GBP/EUR, GBP/CHF | [GMO Coin FX documentation](https://api.coin.z.com/fxdocs/en/) | Invert EUR/GBP using 1/ask and 1/bid. Divide GBP/JPY bid by CHF/JPY ask and GBP/JPY ask by CHF/JPY bid. Average the resulting sides. The CHF legs must be within five seconds. |
| GBP/IDR, GBP/KWD and backup references for all six | [Rates By Exchange Rate API](https://www.exchangerate-api.com) | [Daily GBP rates](https://open.er-api.com/v6/latest/GBP) carry the provider's last update time. The client checks hourly and around publication. A reference over 48 hours old is stale. |
| 1H and 24H | GMO Coin | The selected pair loads completed minute bid and ask closes. Matched closes form indicative midpoints, followed by collected ticks. Candles show the sampled range. There is no intraday series for IDR or KWD. |
| 7D and 30D | [Frankfurter v2](https://frankfurter.dev/) | Historical daily observations, fetched hourly. Daily dates use UTC day boundaries. The watchlist can show a newer midpoint than the last daily close. |
| tGBP pools | [Uniswap v3 on Ethereum](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments) | Rust checks the tGBP/USDC 0.01% and 0.05% fee tiers in `public.ethereum.json`. The browser can also discover tGBP paths through EURC, USDT and WETH. |
| Gas | Ethereum RPC and [Coinbase ETH/GBP](https://api.exchange.coinbase.com/products/ETH-GBP/ticker) | The browser can fall back to [Kraken trades](https://api.kraken.com/0/public/Trades?pair=ETHGBP&count=1). Blocks over 30 seconds old or ETH trades over 60 seconds old cannot produce new profit estimates. |

Prices in the watchlist do not set swap prices. FX observations are indicative. The GBP return assumes one tGBP is worth £1. The peg comparison assumes one USDC is worth $1 and requires a fresh GBP/USD rate. A stablecoin can move away from its peg.

The Rust poller reads [PublicNode](https://ethereum-rpc.publicnode.com) on demand at four-second intervals. It verifies the factory, token identities, decimals and fees. Calls for each pool snapshot use one block hash. Changes to the ticket re-evaluate that snapshot without changing its timestamp.

The standalone dashboard, or a local dashboard without the Rust public feed, uses browser RPC with PublicNode and [dRPC](https://eth.drpc.org) as a fallback. It calls QuoterV2 sequentially at one block number and verifies the canonical hash again before publishing. It caches verified deployments for up to five minutes. Each price, liquidity observation and gas estimate is fetched again. At most 32 routes are sampled in hop-count order, with a notice if capped. The gas budget is 180,000 units plus the greater of 95,000 per hop or the sum of the quoter estimates. The browser checks about every four seconds with priced routes, every twelve seconds with no route and every twenty seconds on errors. It pauses polling in hidden tabs. Available routes and gas estimates may differ between browser and Rust.

Run `npm run check:public` with Node 24 to inspect source timestamps, the latest Ethereum block, pool count and number of priced paths. This command makes read-only requests. It can report a closed FX market or unavailable data. A successful Node check cannot guarantee browser cross-origin access. Vite forwards only the two public GMO ticker and history paths. The standalone file can use GMO's public WebSocket when the ticker request fails.

## Run the full stack locally

Use a current stable Rust toolchain with Cargo, Node.js 24 or newer, npm and a C/C++ build toolchain with CMake for the TLS dependency. On first install the package registries must be reachable. Run from the project root.

In terminal 1, install the frontend packages and launch the Rust service.

```sh
npm ci
npm run engine
```

In terminal 2, launch Vite.

```sh
npm run dev
```

Open **http://127.0.0.1:5173/**. Look for **Rust connected** and **Eval** above the route list. The service listens on IPv4 loopback and accepts `ws://localhost:8080/ws`. For a production frontend build run `npm run build` followed by `npm start` and open **http://127.0.0.1:4173/** with the Rust service still running.

## How a tick works

| Part | Responsibility |
| --- | --- |
| `engine/src/graph.rs` | Indexed u16 tokens, flat pool records, bidirectional adjacency, simple 2 to 4 hop cycles, U256 quotes, net ranking |
| `engine/src/cl.rs` | Q64.96 tick prices, fee and token rounding, bitmap boundaries, signed liquidity crossings |
| `engine/src/paper.rs` | 16 synthetic constant-product pools and 38 cycles per GBP home, deterministic dislocations and atomic paper fills |
| `engine/src/live.rs` | One verified V3 factory, block-pinned HTTP JSON-RPC batches, initialized ticks, base and priority fees, native GBP feed |
| `engine/src/protocol.rs` | Per-connection control messages, serialization and evaluation timing |
| `engine/server/` | Tokio and tokio-tungstenite server, shared public and configured live pollers, latest snapshot delivery and 250 ms clock |
| `frontend/` | React terminal, SVG candlesticks, FX history, Markov direction panel, ticket, execution guards and blotter |

The Rust library and server are separate Cargo packages. The core has its own lockfile so pricing tests and benchmarks can run independently of the networking crate. Each paper graph is indexed once at session creation. Live topology is indexed on the first complete snapshot. Later snapshots replace pool state in place. Distinct parallel pools are allowed. Cycles never repeat a pool or visit any intermediate token twice.

For a constant-product swap let `paid = amountIn * (1_000_000 - feePPM)`. The next leg receives exactly `floor(reserveOut * paid / (reserveIn * 1_000_000 + paid))`. Each leg uses the prior output in atomic units. U256 products widen when necessary. V3 uses U256 prices with U512 intermediate arithmetic, integer input ceilings and output floors. Each tick crossing changes active liquidity. The adapter loads the active bitmap word and its two neighbours. A trade that needs liquidity outside the available snapshot is omitted.

The engine rounds gas costs up to raw home-token units. The estimate uses `(180000 + 95000 × hops) × (baseWei + tipWei) × nativeGBP / 10^18`. It ranks by `out − input − gas` with an exact integer comparison. Fees and curve impact are already in the output. The gross edge is `100 × (out − input) / input`. Non-positive or stale quotes are excluded from the profitable count. Decimal display, price impact, marginal peg comparison and simulated reserve targets may use floating point. The swap path and profitability comparison use integers.

The paper simulator moves target prices every 250 ms. A paper fill commits all legs together. Each tick retains 99.35% of the previous fill disturbance relative to moving target reserves. Venue labels are illustrative. GBP tokens are valued at £1 and USDC at $1 for the displayed peg comparison. No simulated venue or pair implies that a corresponding real market exists.

## WebSocket messages

The service starts with a `hello` message containing the cadence and optional live market metadata. The initial ticket is £1,000. Use a new sequence number for each changed ticket. The dashboard requests a read-only public snapshot when the hello message advertises `public`. Switch to the demo by setting both `public` and `live` to false and choosing any supported home token.

```json
{"kind":"trade_size_gbp","seq":1,"trade_size_gbp":"1000.00","home":"tGBP","live":false,"public":true}
```

A `quotes` message includes `seq`, `eval_us`, `total`, `priced` and up to 100 ranked rows. Use the raw decimal strings for transactions. Public packets also carry the block time, source, price timestamps, gas fees and pool count. To simulate a demo fill, send `kind` equal to `fill`, the ticket sequence, the row's `id`, `rawOut` and `at`, and the slippage in `bps`. The service rechecks the quote, applies the fill and returns a new book containing a `filled` receipt. There is no WebSocket command to sign or send live orders.

## Optional feeds and live execution

For a custom FX reference, set `VITE_FX_URL` to a public CORS-enabled endpoint before starting Vite or building. Select **Configured FX feed** in settings. It is polled every 30 seconds. Supply an array of observations with `base` equal to GBP, `quote`, positive `rate` and an ISO `timestamp` with an explicit timezone or a `date`. A custom rate older than 30 seconds is marked stale. The Markov estimate never affects rankings or submissions.

Live execution is experimental. Validate on a local fork before considering a funded network.

1. Install the optional wallet adapter with `npm run install:live`. Restart Vite or rebuild afterwards. The included standalone preview is paper-only.
2. Copy `live.example.json` to `live.local.json`. Set the actual chain ID, verified original Uniswap V3 SwapRouter with deadline, factory, token addresses, decimals and pairs. The example strings are intentionally empty. The supported fee tiers in the config are 100, 500, 3000 and 10000 ppm, corresponding to 1, 5, 30 and 100 bps. Use 2 to 32 real pools. Router02 and Universal Router are incompatible with this ABI.
3. Set `nativeGbpUrl` to a trusted endpoint returning a positive `gbp` per native coin, up to six decimal places, and an ISO `timestamp` under 60 seconds old. Use a network with EIP-1559, 18 native decimals and an RPC endpoint supporting JSON-RPC batches, EIP-1898 block hashes and `eth_maxPriorityFeePerGas`. Fees such as separate L1 data charges on rollups are excluded.
4. Export `RPC_URL` and `LIVE_CONFIG=./live.local.json` in the shell running `npm run engine`. Rust reads environment variables directly. Never prefix secrets with `VITE_`. The configured engine starts read-only polling even while the UI remains in paper mode.
5. Connect an injected wallet on the configured chain with the input tokens, native gas and an existing allowance to the verified router. No approval is requested automatically. Inspect the token and router contracts independently. Only standard ERC-20 transfers are supported.

The configured live poller checks chain ID, factory relationships, token ordering, decimals, fee and spacing. Every two seconds it requests a fresh snapshot pinned to one canonical block hash. It rejects incomplete batches, locked pools and heads older than 30 seconds. A 250 ms dashboard refresh never resets the snapshot's original age. Quotes expire after five seconds.

**Execute Atomic Hop** packs one V3 exact-input path in the frontend. The wallet adapter checks the account and chain, uses a 45-second deadline, estimates gas with 20% headroom and computes a fee cap of twice the base fee plus the tip. The minimum output is at least the stricter of the user's tolerance and principal plus the greater of estimated or capped gas and one raw unit. It simulates the exact call with `eth_call` before requesting wallet confirmation. A returned hash records submission only. Confirm the receipt independently. Reverts can still consume gas. Depegging, token restrictions and changing market conditions can invalidate a quote.

## Tests and benchmark

```sh
npm run test:rust
npm test
npm run test:ws
npm run bench
```

For the optional DOM and cross-language checks use a paper checkout.

```sh
npm install --no-save jsdom@20
npm run build
npm run test:ui
```

The UI tests use a simulated DOM with a standalone run and a compiled Rust session over a line-oriented test pipe. The parity test compares all 38 rows at five sizes and 24 additional ticks. The separate server test uses an in-memory WebSocket connection.

On this build host, one release run ranked 38 simulated constant-product routes 10,000 times. Median time was 7.959 µs and p99 was 9.166 µs, with zero counted heap allocations in ranking. The measurement excludes changing reserves, serialization, transport, RPC requests and rendering. It does not measure V3 execution time. Run the benchmark on the target host before drawing performance conclusions.

The packaged build passed 22 Rust core tests, 34 JavaScript unit tests and 4 UI and parity checks. Public FX parsers also processed captured responses from GMO Coin and ExchangeRate-API. The public pool tests use deterministic RPC fixtures. This build environment could not resolve the remote API hosts from the runtime, and the offline Cargo cache lacked `tokio-tungstenite`. The networked server build, end-to-end public streaming, visual browser rendering and live wallet execution remain unverified.
