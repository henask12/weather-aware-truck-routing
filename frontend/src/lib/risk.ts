import type { RiskKey } from '@/api/types'
import type { Theme } from '@/lib/theme'

export const RISK_LEVELS: RiskKey[] = ['low', 'moderate', 'high', 'severe', 'no_travel']

export const RISK_LABEL: Record<RiskKey, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  severe: 'Severe',
  no_travel: 'No Travel',
}

type Palette = Record<RiskKey | 'unknown', string>

// The theme (theme.ts) exposes these as --mui-palette-risk-*. Chosen to stay distinguishable with common
// colour-vision deficiencies; every use also shows the text label. The dark palette is
// lifted so each level still stands out on a near-black map.
export const RISK_COLOR: Palette = {
  low: '#2e9e5b',
  moderate: '#e3b505',
  high: '#f07c1a',
  severe: '#d62839',
  no_travel: '#5b1a6e',
  unknown: '#9a9a9a',
}

export const RISK_COLOR_DARK: Palette = {
  low: '#3dbb72',
  moderate: '#f2c94c',
  high: '#ff9442',
  severe: '#ff5468',
  no_travel: '#c77dea',
  unknown: '#8a94a3',
}

/** Hex colour for the map and canvas, which can't read CSS variables. */
export function riskColor(level: RiskKey | null, theme: Theme = 'light'): string {
  return (theme === 'dark' ? RISK_COLOR_DARK : RISK_COLOR)[level ?? 'unknown']
}

/** CSS colour for the DOM: MUI's theme variable, so it follows light/dark by itself. */
export function riskVar(level: RiskKey | null): string {
  return `var(--mui-palette-risk-${level ?? 'unknown'})`
}

export function riskLabel(level: RiskKey | null): string {
  return level ? RISK_LABEL[level] : 'Unknown'
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
