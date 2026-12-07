import { describe, expect, it } from 'vitest'
import type { RoutePath } from '@/api/types'
import { coverageBounds, midpoint, pointAtMile, positionAtTime, splitByCoverage } from './geometry'

// Four vertices along a line of longitude; miles and seconds grow together.
const path: RoutePath = {
  coordinates: [
    [-100, 40],
    [-99, 40],
    [-98, 40],
    [-97, 40],
  ],
  cum_mi: [0, 10, 20, 30],
  cum_time_s: [0, 600, 1800, 2400],
}

describe('positionAtTime', () => {
  it('interpolates between vertices by time', () => {
    expect(positionAtTime(path, 300)).toEqual([-99.5, 40])
    expect(positionAtTime(path, 1200)).toEqual([-98.5, 40])
  })

  it('stays at the ends before departure and after arrival', () => {
    expect(positionAtTime(path, -50)).toEqual([-100, 40])
    expect(positionAtTime(path, 99_999)).toEqual([-97, 40])
  })
})

describe('coverage', () => {
  it('puts boundaries halfway between checkpoints, like the backend', () => {
    expect(coverageBounds([{ mile: 0 }, { mile: 10 }, { mile: 30 }], 30)).toEqual([0, 5, 20, 30])
  })

  it('splits the path into one piece per checkpoint stretch', () => {
    const pieces = splitByCoverage(path, [0, 5, 15, 30])
    expect(pieces).toEqual([
      [
        [-100, 40],
        [-99.5, 40],
      ],
      [
        [-99.5, 40],
        [-99, 40],
        [-98.5, 40],
      ],
      [
        [-98.5, 40],
        [-98, 40],
        [-97, 40],
      ],
    ])
  })

  it('finds points by mile and the midpoint', () => {
    expect(pointAtMile(path, 25)).toEqual([-97.5, 40])
    expect(midpoint(path)).toEqual([-98.5, 40])
  })
})
