import { describe, expect, it } from 'vitest'
import type { Heatmap } from '@/api/types'
import { decodeHeatmap, DEFAULT_SCALE_RULES, framePosition, legendScales, ramp, renderFrame, riskStop } from './heatmap'

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64')
const b64u16 = (values: number[]) => {
  const buffer = Buffer.alloc(values.length * 2)
  values.forEach((v, i) => buffer.writeUInt16LE(v, i * 2))
  return buffer.toString('base64')
}

// A 3x2 grid with two corridor cells (positions 1 and 4) and two hourly frames.
const meta: Heatmap = {
  bounds: { west: -105, south: 39, east: -100, north: 41 },
  width: 3,
  height: 2,
  indices: [1, 4],
  cell_km: 20,
  departure: 1_000_000,
  start: 1_000_000,
  step_s: 3600,
  frames: 2,
  cells: 2,
  risk: b64([0, 4, 2, 255]), // frame 0: [Low, No Travel]; frame 1: [High, unknown]
  wind_mph: b64([10, 60, 30, 255]),
  rain_milli_in: b64u16([0, 300, 1000, 65535]),
  snow_milli_in: b64u16([0, 0, 0, 2500]),
}

describe('decodeHeatmap', () => {
  it('decodes byte and little-endian uint16 arrays', () => {
    const data = decodeHeatmap(meta)
    expect(Array.from(data.risk)).toEqual([0, 4, 2, 255])
    expect(Array.from(data.rain)).toEqual([0, 300, 1000, 65535])
    expect(Array.from(data.snow)).toEqual([0, 0, 0, 2500])
  })
})

describe('framePosition', () => {
  it('maps time to a fractional frame, clamped to the data', () => {
    expect(framePosition(meta, 1_000_000 + 1800)).toBe(0.5)
    expect(framePosition(meta, 0)).toBe(0)
    expect(framePosition(meta, 9_999_999)).toBe(1)
  })
})

describe('renderFrame', () => {
  const pixel = (out: Uint8ClampedArray, index: number) => Array.from(out.slice(index * 4, index * 4 + 4))

  it('paints only corridor cells, at their grid positions', () => {
    const data = decodeHeatmap(meta)
    const out = new Uint8ClampedArray(3 * 2 * 4)
    renderFrame(data, 'risk', 0, out)
    expect(pixel(out, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(out, 1)).toEqual(riskStop(0)) // Low: a faint tint, so the corridor shows
    expect(pixel(out, 1)[3]).toBeGreaterThan(0)
    expect(pixel(out, 1)[3]).toBeLessThan(riskStop(1)[3] / 3) // hazards stand out against calm
    expect(pixel(out, 4)).toEqual(riskStop(4)) // No Travel
  })

  it('blends between hours and falls back to the known side', () => {
    const data = decodeHeatmap(meta)
    const out = new Uint8ClampedArray(3 * 2 * 4)
    renderFrame(data, 'risk', 0.5, out)
    expect(pixel(out, 1)).toEqual(riskStop(1)) // halfway Low -> High = Moderate
    expect(pixel(out, 4)).toEqual(riskStop(4)) // frame 1 unknown: keep No Travel
  })

  it('shows the stronger of rain and snow on the precipitation layer', () => {
    const data = decodeHeatmap(meta)
    const out = new Uint8ClampedArray(3 * 2 * 4)
    renderFrame(data, 'precip', 1, out)
    expect(pixel(out, 1)).toEqual([80, 10, 120, 240]) // 1.0 in/hr of rain
    expect(pixel(out, 4)).toEqual([95, 45, 190, 233]) // 2.5 in/hr of snow (rain unknown)
  })
})

describe('themes', () => {
  const pixel = (out: Uint8ClampedArray, index: number) => Array.from(out.slice(index * 4, index * 4 + 4))

  it('paints the risk layer in the dark palette on a dark map', () => {
    const data = decodeHeatmap(meta)
    const out = new Uint8ClampedArray(3 * 2 * 4)
    renderFrame(data, 'risk', 0, out, 'dark')
    expect(pixel(out, 4)).toEqual(riskStop(4, 'dark'))
    expect(riskStop(4, 'dark')).not.toEqual(riskStop(4, 'light'))
  })
})

describe('rules', () => {
  it('keys the wind scale to the thresholds a plan was scored with', () => {
    const [defaults] = legendScales('wind', 'light')
    expect(defaults.stops.slice(2).map(([value]) => value)).toEqual([...DEFAULT_SCALE_RULES.wind_mph])
    const custom = { ...DEFAULT_SCALE_RULES, wind_mph: [20, 30, 40, 50] as const }
    const [scale] = legendScales('wind', 'light', custom)
    expect(scale.stops.slice(2).map(([value]) => value)).toEqual([20, 30, 40, 50])
  })
})

describe('ramp', () => {
  it('clamps below and above the stops', () => {
    const stops: [number, [number, number, number, number]][] = [
      [0, [0, 0, 0, 0]],
      [10, [100, 100, 100, 100]],
    ]
    expect(ramp(stops, -5)).toEqual([0, 0, 0, 0])
    expect(ramp(stops, 5)).toEqual([50, 50, 50, 50])
    expect(ramp(stops, 50)).toEqual([100, 100, 100, 100])
  })
})
