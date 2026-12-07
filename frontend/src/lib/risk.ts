import type { RiskKey } from '@/api/types'

export const RISK_LEVELS: RiskKey[] = ['low', 'moderate', 'high', 'severe', 'no_travel']

export const RISK_LABEL: Record<RiskKey, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  severe: 'Severe',
  no_travel: 'No Travel',
}

// Keep in sync with --risk-* in index.css. Chosen to stay distinguishable with common
// colour-vision deficiencies; every use also shows the text label.
export const RISK_COLOR: Record<RiskKey | 'unknown', string> = {
  low: '#2e9e5b',
  moderate: '#e3b505',
  high: '#f07c1a',
  severe: '#d62839',
  no_travel: '#5b1a6e',
  unknown: '#9a9a9a',
}

export function riskColor(level: RiskKey | null): string {
  return RISK_COLOR[level ?? 'unknown']
}

export function riskLabel(level: RiskKey | null): string {
  return level ? RISK_LABEL[level] : 'Unknown'
}
