// Small helpers for the Insights charts (plain HTML/CSS charts; no chart library).

/** Round axis ticks from 0 to at least `max`: steps of 1, 2 or 5 times a power of ten,
 * at most `count` intervals. */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1]
  const rough = max / count
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power
  const top = Math.max(step, Math.ceil(max / step) * step)
  const ticks: number[] = []
  for (let value = 0; value <= top + step / 2; value += step) ticks.push(Math.round(value * 1e6) / 1e6)
  return ticks
}

/** 1,284 / 12.9K / 1.2M */
export function compact(value: number): string {
  if (Math.abs(value) < 10_000) return value.toLocaleString('en-US')
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

export function percent(share: number): string {
  if (share > 0 && share < 0.01) return '<1%'
  return `${Math.round(share * 100)}%`
}

/** 38 ms / 4.1 s / 12 s */
export function seconds(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`
}

/** White or near-black, whichever reads better on a filled block (WCAG contrast). */
export function inkOn(hex: string): '#ffffff' | '#111820' {
  const n = Number.parseInt(hex.slice(1), 16)
  const linear = (c: number) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * linear((n >> 16) & 255) + 0.7152 * linear((n >> 8) & 255) + 0.0722 * linear(n & 255)
  const dark = 0.0071 // #111820
  const onWhite = 1.05 / (luminance + 0.05)
  const onDark = (luminance + 0.05) / (dark + 0.05)
  return onWhite >= onDark ? '#ffffff' : '#111820'
}
