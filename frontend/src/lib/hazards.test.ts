import { describe, expect, it } from 'vitest'
import type { Checkpoint, PlanRoute, RiskKey } from '@/api/types'
import type { Plan } from '@/api/types'
import { avoidedHazard, hazards, unforecast, worstMoment } from './hazards'

const cp = (index: number, level: RiskKey | null, load = false): Checkpoint => ({
  index,
  mile: index * 10,
  lat: 0,
  lon: 0,
  eta: index * 600,
  covered_mi: 10,
  level,
  reason: '',
  wind_mph: 10,
  gust_mph: null,
  rain_in_hr: 0,
  snow_in_hr: 0,
  load_rule_applied: load,
})
const route = (levels: (RiskKey | null)[]) =>
  ({ checkpoints: levels.map((level, i) => cp(i, level, level === 'severe')) }) as unknown as PlanRoute

describe('hazards', () => {
  it('merges neighbouring risky checkpoints and keeps the worst', () => {
    const found = hazards(route(['low', 'moderate', 'severe', 'high', 'low', 'high', null, 'moderate']))
    expect(found.map((h) => [h.from.mile, h.to.mile, h.level, h.loadRule])).toEqual([
      [10, 30, 'severe', true],
      [50, 50, 'high', false],
      [70, 70, 'moderate', false],
    ])
    expect(found[0].worst.index).toBe(2)
  })

  it('finds nothing on a Low route and counts gaps in the forecast', () => {
    const r = route(['low', null, 'low', null])
    expect(hazards(r)).toEqual([])
    expect(unforecast(r)).toBe(2)
  })
})

describe('worstMoment', () => {
  it('picks the worst checkpoint of any route, earliest on a tie', () => {
    const a = { ...route(['low', 'high', 'severe']), id: 'A' }
    const b = { ...route(['severe', 'low']), id: 'B' }
    const plan = { departure: 0, routes: [a, b] } as unknown as Plan
    expect(worstMoment(plan)).toMatchObject({ routeId: 'B', hours: 0 })
    const calm = { departure: 0, routes: [{ ...route(['low']), id: 'C' }] } as unknown as Plan
    expect(worstMoment(calm)).toBeNull()
  })
})

describe('avoidedHazard', () => {
  it("names the fastest route's worst stretch when the pick is slower", () => {
    const fast = { ...route(['low', 'high', 'low', 'severe', 'severe']), id: 'A', duration_s: 3600 }
    const pick = { ...route(['low']), id: 'B', duration_s: 3600 + 1620 }
    const plan = { recommended_route_id: 'B', routes: [fast, pick] } as unknown as Plan
    const found = avoidedHazard(plan)
    expect(found?.fastest.id).toBe('A')
    expect([found?.hazard.from.mile, found?.hazard.to.mile, found?.hazard.level]).toEqual([30, 40, 'severe'])
    expect(found?.extraS).toBe(1620)
    expect(avoidedHazard({ ...plan, recommended_route_id: 'A' } as Plan)).toBeNull()
  })
})
