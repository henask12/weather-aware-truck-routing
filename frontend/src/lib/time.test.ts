import { describe, expect, it } from 'vitest'
import { defaultDepartureLocal, formatEta, localInputValue, wallClock, zoneAbbreviation } from './time'

// 2026-12-08 13:20 UTC = 06:20 in Denver (MST, UTC-7) = 16:20 in Nairobi (UTC+3).
const instant = new Date('2026-12-08T13:20:00Z')

describe('time zones', () => {
  it('reads the wall clock in a zone', () => {
    expect(wallClock(instant, 'America/Denver')).toEqual({ year: 2026, month: 12, day: 8, hour: 6, minute: 20 })
    expect(wallClock(instant, 'Africa/Nairobi').hour).toBe(16)
  })

  it('defaults the departure to the next full hour in the origin zone', () => {
    expect(defaultDepartureLocal('America/Denver', instant)).toBe('2026-12-08T07:00')
    expect(defaultDepartureLocal('America/Denver', new Date('2026-12-09T06:30:00Z'))).toBe('2026-12-09T00:00')
  })

  it('writes datetime-local values in the zone, which compare as strings', () => {
    expect(localInputValue(instant, 'America/Denver')).toBe('2026-12-08T06:20')
    expect('2026-12-08T06:00' < localInputValue(instant, 'America/Denver')).toBe(true)
  })

  it('formats ETAs with the zone name', () => {
    const unix = instant.getTime() / 1000
    expect(zoneAbbreviation(unix, 'America/Denver')).toBe('MST')
    // ICU versions differ in punctuation ("Tue, 6:20" vs "Tue 6:20"), so check the parts.
    expect(formatEta(unix, 'America/Denver')).toMatch(/^Tue,? 6:20\s?AM MST$/)
  })
})
