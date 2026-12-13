import { ArrowRight } from 'lucide-react'
import type { Quote } from './demo/brain'
const coins: Record<string, [string, string]> = {
  GBPe: ['#8962ec', '£'],
  tGBP: ['#8962ec', '£'],
  VGBP: ['#8962ec', '£'],
  USDC: ['#2879d5', '$'],
  EURC: ['#245abf', '€'],
  DAI: ['#f4a92a', 'Đ'],
  USDT: ['#26a17b', '₮'],
  WBTC: ['#f69525', '₿'],
  WETH: ['#697793', ''],
  FRAX: ['#303544', 'F'],
  USDS: ['#ff8652', '$'],
}
export function Coin({ s }: { s: string }) {
  const [fill, glyph] = coins[s] ?? ['#4b5968', s[0]]
  return (
    <svg viewBox="0 0 24 24" className="coin" aria-hidden>
      <circle cx="12" cy="12" r="12" fill={fill} />
      {s === 'WETH' ? (
        <>
          <path fill="#fff" d="M12 2 5.8 12 12 15.4 18.2 12zM12 17 5.8 13.4 12 22 18.2 13.4z" />
          <path fill="#bdc8df" d="M12 2v13.4l6.2-3.4zM12 17v5l6.2-8.6" />
        </>
      ) : (
        <>
          {['USDC', 'EURC'].includes(s) && (
            <path
              stroke="#fff"
              strokeWidth="1.25"
              fill="none"
              d="M8 4.3a8.7 8.7 0 0 0 0 15.4M16 4.3a8.7 8.7 0 0 1 0 15.4"
            />
          )}
          <text
            x="12"
            y="17"
            textAnchor="middle"
            fontFamily="Arial,sans-serif"
            fontWeight="700"
            fontSize="15"
            fill="#fff"
          >
            {glyph}
          </text>
        </>
      )}
    </svg>
  )
}
export function Token({ s }: { s: string }) {
  return (
    <span className="tok">
      <Coin s={s} />
      {s}
    </span>
  )
}
export function Path({ q }: { q: Quote }) {
  return (
    <span className="path">
      <Token s={q.legs[0].from} />
      {q.legs.map((l) => (
        <span key={l.id} className="tok">
          <ArrowRight className="arr" />
          <Token s={l.to} />
        </span>
      ))}
    </span>
  )
}
