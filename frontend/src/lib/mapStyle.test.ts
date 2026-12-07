import type { StyleSpecification } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { NIGHT_PAINT, tintNight } from './mapStyle'

const style = {
  version: 8,
  sources: {},
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': 'rgb(12,12,12)' } },
    { id: 'place_city', type: 'symbol', source: 'x', paint: { 'text-color': 'rgb(101,101,101)', 'text-opacity': 0.9 } },
    { id: 'something_new', type: 'line', source: 'x', paint: { 'line-color': '#000' } },
  ],
} as unknown as StyleSpecification

describe('night tint', () => {
  it('lifts the background and labels, keeps other paint and unknown layers', () => {
    const tinted = tintNight(style)
    const [bg, city, other] = tinted.layers as { paint: Record<string, unknown> }[]
    expect(bg.paint['background-color']).toBe(NIGHT_PAINT.background['background-color'])
    expect(city.paint['text-color']).not.toBe('rgb(101,101,101)')
    expect(city.paint['text-opacity']).toBe(0.9)
    expect(other.paint['line-color']).toBe('#000')
    expect((style.layers[0] as { paint: Record<string, unknown> }).paint['background-color']).toBe('rgb(12,12,12)')
  })
})
