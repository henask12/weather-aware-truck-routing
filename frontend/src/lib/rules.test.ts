import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, loadHint, loadPresets } from './rules'

describe('load rules text', () => {
  it("states the brief's load rules by default", () => {
    expect(loadHint()).toBe(
      'Heavy loads raise wind risk: over 40,000 lb, 35–44 mph is Severe; over 30,000 lb, 45–54 mph is No Travel.',
    )
  })

  it('follows configured thresholds', () => {
    const rules = { ...DEFAULT_RULES, wind_mph: [20, 30, 40, 50] as const, load_severe_lb: 36_000 }
    expect(loadHint({ ...rules, wind_mph: [...rules.wind_mph] })).toContain('over 36,000 lb, 30–39 mph is Severe')
  })

  it('offers a load under, between and over the limits', () => {
    expect(loadPresets()).toEqual([20_000, 35_000, 45_000])
    expect(loadPresets({ ...DEFAULT_RULES, load_no_travel_lb: 20_000, load_severe_lb: 30_000 })).toEqual([
      13_000, 25_000, 35_000,
    ])
  })
})
