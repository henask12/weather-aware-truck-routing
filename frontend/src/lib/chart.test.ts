import { describe, expect, it } from 'vitest'
import { compact, inkOn, niceTicks, percent, seconds } from './chart'

describe('chart helpers', () => {
  it('picks round ticks that cover the maximum', () => {
    expect(niceTicks(0)).toEqual([0, 1])
    expect(niceTicks(3)).toEqual([0, 1, 2, 3])
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8])
    expect(niceTicks(48)).toEqual([0, 20, 40, 60])
    expect(niceTicks(1200)).toEqual([0, 500, 1000, 1500])
  })

  it('formats values the way the tiles show them', () => {
    expect(compact(1284)).toBe('1,284')
    expect(compact(12_900)).toBe('12.9K')
    expect(percent(0.456)).toBe('46%')
    expect(percent(0.004)).toBe('<1%')
    expect(seconds(4120)).toBe('4.1 s')
    expect(seconds(38)).toBe('38 ms')
  })

  it('puts dark text on light fills and white on deep ones', () => {
    expect(inkOn('#e3b505')).toBe('#111820') // Moderate
    expect(inkOn('#5b1a6e')).toBe('#ffffff') // No Travel
    expect(inkOn('#d62839')).toBe('#ffffff') // Severe, light theme
  })
})
