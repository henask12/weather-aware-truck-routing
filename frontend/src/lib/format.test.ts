import { describe, expect, it } from 'vitest'
import { formatDuration, formatMiles } from './format'

describe('formatDuration', () => {
  it.each([
    [0, '0m'],
    [29, '0m'],
    [45 * 60, '45m'],
    [13 * 3600 + 40 * 60, '13h 40m'],
    [24.5 * 3600, '24h 30m'],
    [2 * 86400 + 3 * 3600, '51h 0m'],
    [3 * 86400 + 4 * 3600, '3d 4h'],
  ])('%d s -> %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected)
  })
})

describe('formatMiles', () => {
  it.each([
    [4.23, '4.2 mi'],
    [137.4, '137 mi'],
    [1240.6, '1,241 mi'],
  ])('%d -> %s', (miles, expected) => {
    expect(formatMiles(miles)).toBe(expected)
  })
})
