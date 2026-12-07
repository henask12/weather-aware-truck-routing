import type { PlanRoute } from '@/api/types'
import { formatDuration } from '@/lib/format'

/** "incl. a 30-min break" / "incl. a 30-min break and a 10-h rest" / "" for none. */
export function stopsSummary(route: PlanRoute): string {
  const stops = route.stops ?? []
  if (stops.length === 0) return ''
  const breaks = stops.filter((s) => s.kind === 'break').length
  const rests = stops.filter((s) => s.kind === 'rest').length
  const parts = [
    breaks === 1 ? 'a 30-min break' : breaks > 1 ? `${breaks} 30-min breaks` : '',
    rests === 1 ? 'a 10-h rest' : rests > 1 ? `${rests} 10-h rests` : '',
  ].filter(Boolean)
  return `incl. ${parts.join(' and ')}`
}

/** "7h 40m driving + 10h 30m of required stops", for the recommendation line. */
export function driveBreakdown(route: PlanRoute): string | null {
  if (!route.drive_s || !route.stops?.length) return null
  return `${formatDuration(route.drive_s)} driving + ${formatDuration(route.duration_s - route.drive_s)} of required stops`
}
