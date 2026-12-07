import { describe, expect, it } from 'vitest'
import { ApiError, parseServerTiming } from './client'

describe('parseServerTiming', () => {
  it('reads durations and quoted descriptions that contain commas and semicolons', () => {
    const header =
      'routing;dur=4283;desc="3 routes, 2 provider alternatives | fastest 1.9s kept; left 2.0s over 1.5x time", ' +
      'weather;dur=581, scoring;dur=120'
    expect(parseServerTiming(header)).toEqual([
      {
        name: 'routing',
        ms: 4283,
        description: '3 routes, 2 provider alternatives | fastest 1.9s kept; left 2.0s over 1.5x time',
      },
      { name: 'weather', ms: 581, description: '' },
      { name: 'scoring', ms: 120, description: '' },
    ])
  })

  it('handles a missing header', () => {
    expect(parseServerTiming(null)).toEqual([])
  })
})

describe('ApiError', () => {
  it('flattens nested field errors into readable lines', () => {
    const error = new ApiError(400, 'invalid_request', 'Some fields need fixing.', {
      departure_local: ['Departure is in the past.'],
      origin: { lat: ['Only places in the US and Canada are supported.'] },
    })
    expect(error.fieldMessages()).toEqual([
      'departure_local: Departure is in the past.',
      'origin: lat: Only places in the US and Canada are supported.',
    ])
  })
})
