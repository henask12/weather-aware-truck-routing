import type { RiskRules } from '@/api/types'

// The risk rules as the form explains them. They come from GET /api/rules (the server's
// configured thresholds); until that answers, the brief's defaults are shown.

export const DEFAULT_RULES: RiskRules = {
  wind_mph: [25, 35, 45, 55],
  rain_in_hr: [0.1, 0.25, 0.5, 1],
  snow_in_hr: [0.5, 1, 2, 3],
  load_no_travel_lb: 30_000,
  load_severe_lb: 40_000,
  ranking: ['no_travel_miles', 'severe_miles', 'high_miles', 'avg_risk', 'duration'],
}

const pounds = (lb: number) => lb.toLocaleString('en-US')

/** "35–44 mph" for whole-number edges (as the brief writes them), else "35–44.5 mph". */
function band(from: number, to: number): string {
  const upper = Number.isInteger(from) && Number.isInteger(to) ? to - 1 : to
  return `${from}–${upper} mph`
}

/** How the load rules raise wind risk, in the server's numbers. */
export function loadHint(rules: RiskRules = DEFAULT_RULES): string {
  const [, high, severe, noTravel] = rules.wind_mph
  return (
    `Heavy loads raise wind risk: over ${pounds(rules.load_severe_lb)} lb, ${band(high, severe)} is Severe; ` +
    `over ${pounds(rules.load_no_travel_lb)} lb, ${band(severe, noTravel)} is No Travel.`
  )
}

/** Three loads that show the rules: under both limits, between them, and over both. */
export function loadPresets(rules: RiskRules = DEFAULT_RULES): number[] {
  const low = Math.min(rules.load_no_travel_lb, rules.load_severe_lb)
  const high = Math.max(rules.load_no_travel_lb, rules.load_severe_lb)
  const round = (lb: number) => Math.round(lb / 1000) * 1000
  const presets = [round((low * 2) / 3), round((low + high) / 2), round(high + 5000)]
  return [...new Set(presets)].filter((lb) => lb > 0 && lb <= 100_000)
}
