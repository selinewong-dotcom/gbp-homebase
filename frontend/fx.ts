export const currencies = ['USD', 'EUR', 'JPY', 'CHF', 'IDR', 'KWD'] as const
export type Currency = (typeof currencies)[number]
export const frames = { '1H': 3600, '24H': 86400, '7D': 604800, '30D': 2592000 }
export type Frame = keyof typeof frames
export type Point = { time: number; rate: number }
export type Rates = Record<Currency, Point[]>
export const base = [1.2846, 1.1734, 193.62, 1.1267, 20842.51, 0.3942]
export function digits(c: Currency) {
  return c === 'IDR' ? 2 : c === 'JPY' ? 3 : 5
}
export function format(c: Currency, r: number, d = digits(c)) {
  return r.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d })
}
// Sample one continuous seeded tape at all resolutions. Anchor now to the last sample.
function noise(x: number, s: number) {
  const f = (n: number) => {
    const v = Math.sin(n * 91.33 + s * 159.31) * 43111.192
    return v - Math.floor(v) - 0.5
  }
  const k = Math.floor(x)
  return f(k) + (f(k + 1) - f(k)) * (x - k)
}
const shape = [
  0, 0.06, 0.04, 0.18, 0.09, 0.1, 0.23, 0.17, 0.36, 0.4, 0.33, 0.38, 0.27, 0.27, 0.16, 0.24, 0.32, 0.29,
  0.54, 0.62, 0.51, 0.56, 0.64, 0.59, 0.79, 0.74, 0.83, 0.62, 0.6, 0.69, 0.64, 0.73, 0.84, 0.84, 0.97,
  0.88, 0.91, 1,
]
function tape(t: number, i: number) {
  const pos = Math.max(0, 1 + t / 86400) * (shape.length - 1)
  const k = Math.floor(pos)
  const slope =
    t < -86400
      ? -1 + noise(t / 280000, i + 65) * 2
      : shape[k] + ((shape[k + 1] ?? 1) - shape[k]) * (pos - k) - 1
  let v = slope * [0.0042, -0.002, 0.0031, -0.0015, 0.005, 0.0018][i]
  for (const n of [13, 37, 85, 168, 492, 1200, 3400, 9100, 36000, 90000])
    v +=
      Math.pow(n / 600, 0.34) *
      0.00034 *
      (noise(t / n, 31 * i + n) - noise(0, 31 * i + n)) *
      (n > 3400 ? 0.36 : 1)
  return v
}
export function history(c: Currency, frame: Frame, now: number, epoch: number): Point[] {
  const i = currencies.indexOf(c)
  const step = frames[frame] / 480
  return Array.from({ length: 481 }, (_, j) => {
    const sec = step * (j - 480)
    const t = sec + (now - epoch) / 1000
    return {
      time: now + 1000 * sec,
      rate:
        base[i] *
        (1 +
          tape(Math.min(0, t), i) +
          (t > 0 ? 0.00017 * noise(t / 25, 77 + i) + 0.0001 * Math.sin(t / 81 + i) : 0)),
    }
  })
}
// Market Desk's direction model. One observation per minute, with Laplace smoothing.
export function direction(points: Point[]) {
  const counts = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  let prev = 0,
    last = -1,
    bucket = -1,
    n = 0
  for (const p of points) {
    const minute = Math.floor(p.time / 60000)
    if (minute <= bucket) continue
    bucket = minute
    if (prev) {
      const move = p.rate / prev - 1,
        state = move > 0.0005 ? 0 : move < -0.0005 ? 2 : 1
      if (last >= 0) {
        counts[last][state]++
        n++
      }
      last = state
    }
    prev = p.rate
  }
  const row = counts[last] ?? [0, 0, 0],
    samples = row.reduce((a, b) => a + b, 0)
  return {
    ready: n >= 20 && samples >= 5,
    samples,
    probabilities: row.map((x) => (x + 1) / (samples + 3)),
  }
}
