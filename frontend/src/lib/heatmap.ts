import type { Heatmap } from '@/api/types'
import { hexToRgb, RISK_COLOR, RISK_COLOR_DARK } from '@/lib/risk'
import type { Theme } from '@/lib/theme'

// The heatmap is drawn as a tiny image, one pixel per corridor cell. The map stretches it with
// linear filtering on the GPU, which turns the cells into a smooth field for free. Moving the
// slider only recomputes these few hundred pixels (blending the two nearest hourly frames) —
// no network, no React re-render of the map.

export type HeatLayer = 'risk' | 'wind' | 'precip'

export const UNKNOWN_U8 = 255
export const UNKNOWN_U16 = 65535

export interface DecodedHeatmap {
  meta: Heatmap
  risk: Uint8Array
  wind: Uint8Array
  rain: Uint16Array // thousandths of an inch per hour
  snow: Uint16Array
}

function bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function uint16LE(base64: string): Uint16Array {
  const raw = bytes(base64)
  const view = new DataView(raw.buffer)
  const out = new Uint16Array(raw.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = view.getUint16(i * 2, true)
  return out
}

export function decodeHeatmap(meta: Heatmap): DecodedHeatmap {
  return {
    meta,
    risk: bytes(meta.risk),
    wind: bytes(meta.wind_mph),
    rain: uint16LE(meta.rain_milli_in),
    snow: uint16LE(meta.snow_milli_in),
  }
}

/** Fractional frame index for a unix time, clamped to the available frames. */
export function framePosition(meta: Heatmap, unix: number): number {
  const position = (unix - meta.start) / meta.step_s
  return Math.min(Math.max(position, 0), meta.frames - 1)
}

type RGBA = [number, number, number, number]
type Stop = [number, RGBA]

// Alpha grows with severity, from a clearly visible tint for calm cells (so the corridor
// always shows) to nearly opaque for No Travel. Risk stops use the theme's risk palette.
function rgba(hex: string, alpha: number): RGBA {
  return [...hexToRgb(hex), alpha] as RGBA
}

function riskStops(theme: Theme): Stop[] {
  const c = theme === 'dark' ? RISK_COLOR_DARK : RISK_COLOR
  return [
    [0, rgba(c.low, 100)],
    [1, rgba(c.moderate, 170)],
    [2, rgba(c.high, 200)],
    [3, rgba(c.severe, 220)],
    [4, rgba(c.no_travel, 240)],
  ]
}

// Wind: calm is a pale blue wash; from 25 mph the colours match the risk levels.
function windStops(theme: Theme): Stop[] {
  const c = theme === 'dark' ? RISK_COLOR_DARK : RISK_COLOR
  return [
    [0, [120, 170, 255, 55]],
    [15, [120, 170, 255, 110]],
    [25, rgba(c.moderate, 170)],
    [35, rgba(c.high, 200)],
    [45, rgba(c.severe, 220)],
    [55, rgba(c.no_travel, 240)],
  ]
}

const RAIN_STOPS: Stop[] = [
  [0, [150, 190, 255, 45]],
  [0.02, [90, 150, 255, 100]],
  [0.1, [60, 110, 230, 160]],
  [0.25, [30, 70, 200, 195]],
  [0.5, [110, 40, 180, 220]],
  [1, [80, 10, 120, 240]],
]
const SNOW_STOPS: Stop[] = [
  [0, [210, 210, 255, 45]],
  [0.1, [200, 200, 255, 110]],
  [0.5, [170, 150, 255, 170]],
  [1, [140, 100, 240, 200]],
  [2, [110, 60, 210, 225]],
  [3, [80, 30, 170, 240]],
]

const STOPS: Record<Theme, { risk: Stop[]; wind: Stop[] }> = {
  light: { risk: riskStops('light'), wind: windStops('light') },
  dark: { risk: riskStops('dark'), wind: windStops('dark') },
}

export interface LegendScale {
  label: string
  unit: string
  stops: Stop[]
}

export function legendScales(layer: Exclude<HeatLayer, 'risk'>, theme: Theme): LegendScale[] {
  if (layer === 'wind') return [{ label: 'Sustained wind', unit: 'mph', stops: STOPS[theme].wind }]
  return [
    { label: 'Rain', unit: 'in/hr', stops: RAIN_STOPS },
    { label: 'Snow', unit: 'in/hr', stops: SNOW_STOPS },
  ]
}

/** The colour a calm-to-severe value gets on the risk layer, for tests and the legend. */
export function riskStop(level: number, theme: Theme = 'light'): RGBA {
  return STOPS[theme].risk[level][1]
}

/** CSS gradient for a scale, one evenly spaced colour stop per data stop. */
export function scaleGradient(stops: Stop[]): string {
  const last = stops.length - 1
  const parts = stops.map(([, [r, g, b, a]], i) => `rgba(${r} ${g} ${b} / ${(a / 255).toFixed(2)}) ${((i / last) * 100).toFixed(1)}%`)
  return `linear-gradient(to right, ${parts.join(', ')})`
}

export function ramp(stops: Stop[], value: number): RGBA {
  if (value <= stops[0][0]) return stops[0][1]
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i]
    if (value <= v1) {
      const [v0, c0] = stops[i - 1]
      const t = (value - v0) / (v1 - v0)
      return [0, 1, 2, 3].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * t)) as RGBA
    }
  }
  return stops[stops.length - 1][1]
}

/** Blend two frames of a value; an unknown side yields the other side (or NaN if both). */
function blend(a: number, b: number, t: number, unknown: number): number {
  if (a === unknown && b === unknown) return Number.NaN
  if (a === unknown) return b
  if (b === unknown) return a
  return a + (b - a) * t
}

/**
 * Write the RGBA pixels for `layer` at fractional frame `position` into `out`
 * (length width * height * 4). Pixels outside the corridor stay transparent.
 */
export function renderFrame(
  data: DecodedHeatmap,
  layer: HeatLayer,
  position: number,
  out: Uint8ClampedArray,
  theme: Theme = 'light',
): void {
  const stops = STOPS[theme]
  const { meta } = data
  out.fill(0)
  const f0 = Math.floor(position)
  const f1 = Math.min(f0 + 1, meta.frames - 1)
  const t = position - f0
  const cells = meta.cells
  for (let c = 0; c < cells; c++) {
    const a = f0 * cells + c
    const b = f1 * cells + c
    let color: RGBA | null = null
    if (layer === 'risk') {
      const v = blend(data.risk[a], data.risk[b], t, UNKNOWN_U8)
      if (!Number.isNaN(v)) color = ramp(stops.risk, v)
    } else if (layer === 'wind') {
      const v = blend(data.wind[a], data.wind[b], t, UNKNOWN_U8)
      if (!Number.isNaN(v)) color = ramp(stops.wind, v)
    } else {
      const rain = blend(data.rain[a], data.rain[b], t, UNKNOWN_U16)
      const snow = blend(data.snow[a], data.snow[b], t, UNKNOWN_U16)
      if (!Number.isNaN(rain) || !Number.isNaN(snow)) {
        const rainColor = ramp(RAIN_STOPS, Number.isNaN(rain) ? 0 : rain / 1000)
        const snowColor = ramp(SNOW_STOPS, Number.isNaN(snow) ? 0 : snow / 1000)
        color = snowColor[3] > rainColor[3] ? snowColor : rainColor
      }
    }
    if (color) out.set(color, meta.indices[c] * 4)
  }
}
