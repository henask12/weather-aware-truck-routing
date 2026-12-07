import { describe, expect, it } from 'vitest'
import { MAX_RECENT, withTrip, type RecentTrip } from './recent'

const trip = (id: string): RecentTrip => ({
  id,
  origin: 'Denver, CO',
  destination: 'Chicago, IL',
  departure: 0,
  timezone: 'America/Denver',
  loadLb: 35000,
  recommended: 'A',
  worst: 'low',
})

describe('recent trips', () => {
  it('puts the latest trip first without duplicates', () => {
    const list = withTrip([trip('a'), trip('b'), trip('c')], trip('b'))
    expect(list.map((t) => t.id)).toEqual(['b', 'a', 'c'])
  })

  it('keeps at most MAX_RECENT trips', () => {
    let list: RecentTrip[] = []
    for (let i = 0; i < MAX_RECENT + 3; i++) list = withTrip(list, trip(String(i)))
    expect(list).toHaveLength(MAX_RECENT)
    expect(list[0].id).toBe(String(MAX_RECENT + 2))
  })
})
