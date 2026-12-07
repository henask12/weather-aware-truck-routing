import { useId } from 'react'
import { parseRoad, type ParsedRoad } from '@/lib/roads'

// Road names drawn the way drivers read them on signs: an Interstate shield for "I-80",
// a US-route shield for "US-20", and a plain route box for anything else ("CO-9", "A1").
// Signs look the same by day and night, so their colours don't follow the app theme.
const SIGN_INK = '#1c2430'

function shieldLabel(road: ParsedRoad, name: string): string {
  if (road.kind === 'interstate') return `Interstate ${road.number}`
  if (road.kind === 'us') return `US ${road.number}`
  return name
}

export function RoadShield({ name }: { name: string }) {
  const clipId = useId()
  const road = parseRoad(name)
  const text = road.kind === 'other' && road.prefix ? `${road.prefix} ${road.number}` : road.number
  const wide = road.number.length > 2
  const w = road.kind === 'other' ? Math.max(24, 6.5 * text.length + 8) : wide ? 30 : 24

  let shape
  if (road.kind === 'interstate') {
    const outline = `M2 2.5 C${w * 0.33} 4 ${w * 0.67} 4 ${w - 2} 2.5 C${w - 0.5} 9 ${w - 1} 16.5 ${w / 2} 22.5 C1 16.5 0.5 9 2 2.5 Z`
    shape = (
      <>
        <clipPath id={clipId}>
          <rect x="0" y="0" width={w} height="8" />
        </clipPath>
        <path d={outline} fill="var(--interstate)" stroke="#fff" strokeWidth="1" />
        <path d={outline} fill="var(--shield-red)" clipPath={`url(#${CSS.escape(clipId)})`} />
        <text x={w / 2} y="17" textAnchor="middle" fontSize={wide ? 9 : 10} fontWeight="700" fill="#fff">
          {text}
        </text>
      </>
    )
  } else if (road.kind === 'us') {
    shape = (
      <>
        <path
          d={`M3 2 H${w - 3} C${w - 3} 4 ${w - 1.5} 5 ${w - 1} 5 V10 C${w - 1} 16 ${w * 0.72} 20.5 ${w / 2} 22.5 C${w * 0.28} 20.5 1 16 1 10 V5 C1.5 5 3 4 3 2 Z`}
          fill="#fff"
          stroke={SIGN_INK}
          strokeWidth="1.4"
        />
        <text x={w / 2} y="15.5" textAnchor="middle" fontSize={wide ? 8.5 : 10} fontWeight="700" fill={SIGN_INK}>
          {text}
        </text>
      </>
    )
  } else {
    shape = (
      <>
        <rect x="1" y="3" width={w - 2} height="18" rx="3" fill="#fff" stroke={SIGN_INK} strokeWidth="1.2" />
        <text x={w / 2} y="15.5" textAnchor="middle" fontSize="9" fontWeight="700" fill={SIGN_INK}>
          {text}
        </text>
      </>
    )
  }

  const label = shieldLabel(road, name)
  return (
    <span className="inline-flex items-center" title={label}>
      <svg width={w} height="24" viewBox={`0 0 ${w} 24`} role="img" aria-label={label}>
        {shape}
      </svg>
      {road.direction && <span className="ml-0.5 text-xs font-semibold text-muted-foreground">{road.direction}</span>}
    </span>
  )
}

export function RoadShields({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="text-sm text-muted-foreground">Local roads</span>
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {names.map((name) => (
        <RoadShield key={name} name={name} />
      ))}
    </span>
  )
}
