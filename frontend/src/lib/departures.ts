import type { DepartureOption } from '@/api/types'

// "Is there a better time to leave?" from the plan's departure options.

/** Risk as the ranking sees it, worst first; whole miles so forecast noise can't win. */
function riskKey(option: DepartureOption): number[] {
  const { no_travel, severe, high, moderate } = option.miles
  return [no_travel, severe, high, moderate, option.unknown_mi].map(Math.round)
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/** The departure to suggest: the least risk within the window, the earliest arrival among
 * equals. Null when leaving as planned is already as good as it gets. */
export function betterDeparture(options: DepartureOption[]): DepartureOption | null {
  if (options.length === 0) return null
  const now = options[0]
  let best = now
  for (const option of options) {
    const order = compare(riskKey(option), riskKey(best))
    if (order < 0 || (order === 0 && option.arrival < best.arrival)) best = option
  }
  return best.offset_h === 0 || compare(riskKey(best), riskKey(now)) >= 0 ? null : best
}

/** "25 mi Severe, 10 mi High" or "Low the whole way". */
export function riskSummary(option: DepartureOption): string {
  const parts = (
    [
      ['no_travel', 'No Travel'],
      ['severe', 'Severe'],
      ['high', 'High'],
      ['moderate', 'Moderate'],
    ] as const
  )
    .filter(([key]) => option.miles[key] >= 0.5)
    .map(([key, label]) => `${Math.round(option.miles[key])} mi ${label}`)
  return parts.length ? parts.join(', ') : 'Low the whole way'
}
