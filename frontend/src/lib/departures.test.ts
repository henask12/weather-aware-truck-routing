import { describe, expect, it } from 'vitest'
import type { DepartureOption, RiskKey } from '@/api/types'
import { betterDeparture, riskSummary } from './departures'

const option = (offset_h: number, severe: number, route_id = 'A', arrival = offset_h * 3600 + 18000): DepartureOption => ({
  offset_h,
  departure: offset_h * 3600,
  route_id,
  arrival,
  worst_level: (severe ? 'severe' : 'low') as RiskKey,
  miles: { moderate: 0, high: 0, severe, no_travel: 0 },
  unknown_mi: 0,
})

describe('betterDeparture', () => {
  it('suggests the earliest departure that avoids the risk', () => {
    const found = betterDeparture([option(0, 80, 'B'), option(1, 40), option(2, 0), option(3, 0)])
    expect(found?.offset_h).toBe(2)
  })

  it('stays quiet when leaving now is already the safest', () => {
    expect(betterDeparture([option(0, 0, 'B'), option(1, 0), option(2, 0)])).toBeNull()
    expect(betterDeparture([option(0, 30), option(1, 30), option(2, 60)])).toBeNull()
  })

  it('ignores differences under half a mile', () => {
    expect(betterDeparture([option(0, 0.3), option(1, 0)])).toBeNull()
  })
})

describe('riskSummary', () => {
  it('lists the levels above Low, worst first', () => {
    const o = option(0, 25)
    o.miles.high = 10
    expect(riskSummary(o)).toBe('25 mi Severe, 10 mi High')
    expect(riskSummary(option(0, 0))).toBe('Low the whole way')
  })
})
