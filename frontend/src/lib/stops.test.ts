import { describe, expect, it } from 'vitest'
import type { DriverStop, PlanRoute } from '@/api/types'
import { driveBreakdown, stopsSummary } from './stops'

const stop = (kind: DriverStop['kind']): DriverStop => ({ kind, mile: 0, lat: 0, lon: 0, arrive: 0, leave: 0 })
const route = (stops: DriverStop[], drive_s = 12 * 3600, duration_s = 22.5 * 3600) =>
  ({ stops, drive_s, duration_s }) as unknown as PlanRoute

describe('driver stops text', () => {
  it('names the stops a route needs', () => {
    expect(stopsSummary(route([]))).toBe('')
    expect(stopsSummary(route([stop('break')]))).toBe('incl. a 30-min break')
    expect(stopsSummary(route([stop('break'), stop('rest'), stop('break')]))).toBe(
      'incl. 2 30-min breaks and a 10-h rest',
    )
  })

  it('splits driving from stopped time', () => {
    expect(driveBreakdown(route([stop('break'), stop('rest')]))).toBe('12h 0m driving + 10h 30m of required stops')
    expect(driveBreakdown(route([]))).toBeNull()
  })
})
