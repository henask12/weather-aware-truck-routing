import type { Checkpoint, Plan, PlanRoute, RiskKey } from '@/api/types'
import { RISK_LEVELS } from '@/lib/risk'

/** A run of consecutive checkpoints at Moderate or worse: one line in the Hazards list. */
export interface Hazard {
  from: Checkpoint
  to: Checkpoint
  worst: Checkpoint // the checkpoint with the highest level (the first one, on a tie)
  level: RiskKey
  loadRule: boolean
}

const rank = (level: RiskKey | null) => (level ? RISK_LEVELS.indexOf(level) : -1)
const risky = (cp: Checkpoint) => rank(cp.level) > 0

/** The route's hazards in driving order. Checkpoints without a forecast end a run; they are
 * counted separately (`unforecast`) rather than guessed at. */
export function hazards(route: PlanRoute): Hazard[] {
  const out: Hazard[] = []
  let run: Checkpoint[] = []
  const flush = () => {
    if (run.length === 0) return
    const worst = run.reduce((a, b) => (rank(b.level) > rank(a.level) ? b : a))
    out.push({
      from: run[0],
      to: run[run.length - 1],
      worst,
      level: worst.level as RiskKey,
      loadRule: run.some((cp) => cp.load_rule_applied),
    })
    run = []
  }
  for (const cp of route.checkpoints) {
    if (risky(cp)) run.push(cp)
    else flush()
  }
  flush()
  return out
}

export function unforecast(route: PlanRoute): number {
  return route.checkpoints.filter((cp) => cp.level === null).length
}

/** The worst checkpoint of any route (the earliest, on a tie), with its hours after departure:
 * where the slider's "Worst weather" button jumps. Null when every route is Low. */
export function worstMoment(plan: Plan): { routeId: string; checkpoint: Checkpoint; hours: number } | null {
  let best: { routeId: string; checkpoint: Checkpoint } | null = null
  for (const route of plan.routes) {
    for (const cp of route.checkpoints) {
      if (!risky(cp)) continue
      const better =
        !best ||
        rank(cp.level) > rank(best.checkpoint.level) ||
        (rank(cp.level) === rank(best.checkpoint.level) && cp.eta < best.checkpoint.eta)
      if (better) best = { routeId: route.id, checkpoint: cp }
    }
  }
  return best && { ...best, hours: (best.checkpoint.eta - plan.departure) / 3600 }
}

/** When the pick isn't the fastest route: the hazard on the fastest route that cost it the
 * recommendation (its worst stretch; the longest on a tie), and how much time the pick adds. */
export function avoidedHazard(plan: Plan): { fastest: PlanRoute; hazard: Hazard; extraS: number } | null {
  const recommended = plan.routes.find((r) => r.id === plan.recommended_route_id)
  const fastest = plan.routes.reduce((a, b) => (b.duration_s < a.duration_s ? b : a))
  if (!recommended || fastest.id === recommended.id) return null
  const found = hazards(fastest)
  if (found.length === 0) return null
  const length = (h: Hazard) => h.to.mile - h.from.mile
  const hazard = found.reduce((a, b) =>
    rank(b.level) > rank(a.level) || (rank(b.level) === rank(a.level) && length(b) > length(a)) ? b : a,
  )
  return { fastest, hazard, extraS: recommended.duration_s - fastest.duration_s }
}
