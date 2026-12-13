// The original V3 SwapRouter. Router02 has a different tuple and no deadline field.
export const exactInputAbi = [
  {
    type: 'function',
    stateMutability: 'payable',
    name: 'exactInput',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'path', type: 'bytes' },
          { name: 'recipient', type: 'address' },
          { name: 'deadline', type: 'uint256' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'amountOutMinimum', type: 'uint256' },
        ],
      },
    ],
    outputs: [{ name: 'amountOut', type: 'uint256' }],
  },
] as const

export type LiveInfo = {
  chainId: number
  router: string
  home: string
  tokens: Record<string, { address: string; decimals: number }>
}
export type LiveQuote = {
  input: number
  at: number
  profitable: boolean
  block?: string
  rawIn?: string
  rawOut?: string
  gasRaw?: string
  nativeGbpMicro?: string
  baseWei?: string
  tipWei?: string
  legs: { from: string; to: string; fee: number; id: string }[]
}
type Rpc = (method: string, params: unknown[]) => Promise<unknown>
type Encoder = (args: {
  path: string
  recipient: string
  deadline: bigint
  amountIn: bigint
  amountOutMinimum: bigint
}) => string
const maxUint = (1n << 256n) - 1n
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason)
}
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b
const hex = (n: bigint) => '0x' + n.toString(16)
function address(value: unknown) {
  check(
    typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) > 0n,
    'Invalid address.',
  )
  return value.toLowerCase()
}
function units(value: unknown, allowZero = false) {
  check(typeof value === 'string' && /^\d{1,78}$/.test(value), 'Missing or malformed live amount.')
  const n = BigInt(value)
  check(n <= maxUint && (allowZero || n > 0n), 'Amount outside supported range.')
  return n
}
function rpcQuantity(value: unknown) {
  check(typeof value === 'string' && /^0x[\da-f]{1,64}$/i.test(value), 'Unexpected RPC response.')
  return BigInt(value)
}
function fresh(quote: LiveQuote, now: number) {
  check(
    Number.isSafeInteger(quote.at) && quote.at <= now + 1000 && now - quote.at <= 5000,
    'Quote expired. Select a fresh route.',
  )
}

export function packPath(info: LiveInfo, legs: LiveQuote['legs']) {
  check(legs.length >= 2 && legs.length <= 4, 'Invalid hop count.')
  const token = (s: string) => address(info.tokens[s]?.address)
  let current = info.home
  const visited = new Set<string>(),
    pools = new Set<string>(),
    pairs = new Set<string>()
  let path = token(current)
  for (const leg of legs) {
    const a = token(leg.from),
      b = token(leg.to),
      pool = address(leg.id)
    const pair = [a, b].sort().join('/') + '/' + leg.fee
    check(
      leg.from === current && a !== b && !visited.has(a),
      'Route is disconnected or repeats a token.',
    )
    check(!pools.has(pool) && !pairs.has(pair), 'Route repeats a pool.')
    check([100, 500, 3000, 10000].includes(leg.fee), 'Unsupported V3 fee tier.')
    visited.add(a)
    pools.add(pool)
    pairs.add(pair)
    path += leg.fee.toString(16).padStart(6, '0') + b.slice(2)
    current = leg.to
  }
  check(current === info.home, 'Route does not return to the home token.')
  return path
}

// The encoder and RPC boundary are injectable for deterministic tests without a wallet.
export async function submitOrder(
  rpc: Rpc,
  encode: Encoder,
  account: string,
  info: LiveInfo,
  quote: LiveQuote,
  bps: number,
  now = Date.now,
) {
  fresh(quote, now())
  check(quote.block && quote.profitable, 'Select a profitable live quote.')
  check(Number.isSafeInteger(info.chainId) && info.chainId > 0, 'Invalid chain.')
  check(Number.isInteger(bps) && bps >= 1 && bps <= 500, 'Slippage must be 0.01% to 5%.')
  const recipient = address(account),
    router = address(info.router)
  const path = packPath(info, quote.legs)
  const decimals = info.tokens[info.home].decimals
  check(Number.isInteger(decimals) && decimals >= 2 && decimals <= 36, 'Invalid home token precision.')
  const scale = 10n ** BigInt(decimals)
  const amountIn = units(quote.rawIn),
    out = units(quote.rawOut),
    gasRaw = units(quote.gasRaw)
  check(
    Number.isFinite(quote.input) &&
      quote.input >= 0.01 &&
      quote.input <= 1_000_000 &&
      amountIn === (BigInt(Math.round(quote.input * 100)) * scale) / 100n,
    'Quoted input does not match the ticket.',
  )
  const price = units(quote.nativeGbpMicro),
    base = units(quote.baseWei, true),
    tip = units(quote.tipWei, true)
  const cap = 2n * base + tip
  check(cap > 0n && cap <= maxUint, 'Missing fee data.')
  const limit = ceil(out * BigInt(10000 - bps), 10000n)
  const deadline = BigInt(Math.floor(now() / 1000) + 45)
  const outputFloor = (gasCost: bigint) => {
    const cost = amountIn + gasCost + 1n
    check(out >= cost, 'Gas exceeds the quoted profit.')
    return limit > cost ? limit : cost
  }
  const data = (amountOutMinimum: bigint) =>
    encode({ path, recipient, deadline, amountIn, amountOutMinimum })
  const transaction = {
    from: recipient,
    to: router,
    value: '0x0',
    maxFeePerGas: hex(cap),
    maxPriorityFeePerGas: hex(tip),
    data: data(outputFloor(gasRaw)),
  }
  const assertWallet = async () => {
    const [chain, accounts] = await Promise.all([rpc('eth_chainId', []), rpc('eth_accounts', [])])
    check(rpcQuantity(chain) === BigInt(info.chainId), 'Switch to the configured network.')
    check(
      Array.isArray(accounts) && address(accounts[0]) === recipient,
      'Reconnect the selected wallet account.',
    )
    fresh(quote, now())
  }
  await assertWallet()
  const estimate = rpcQuantity(await rpc('eth_estimateGas', [transaction]))
  check(estimate > 0n, 'Gas estimation failed.')
  const gas = ceil(estimate * 120n, 100n)
  // 18 native decimals and six decimal places in the GBP price.
  const gasCeiling = ceil(gas * cap * price * scale, 10n ** 24n)
  const minimum = outputFloor(gasCeiling > gasRaw ? gasCeiling : gasRaw)
  const final = { ...transaction, gas: hex(gas), data: data(minimum) }
  const received = await rpc('eth_call', [final, 'latest'])
  check(
    typeof received === 'string' && received.length === 66 && rpcQuantity(received) >= minimum,
    'Router simulation missed the minimum output.',
  )
  await assertWallet()
  const hash = await rpc('eth_sendTransaction', [{ ...final, chainId: hex(BigInt(info.chainId)) }])
  check(
    typeof hash === 'string' && /^0x[\da-f]{64}$/i.test(hash),
    'Check submission status in your wallet before retrying.',
  )
  return hash
}
