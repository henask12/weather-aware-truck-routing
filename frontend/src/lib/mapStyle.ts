import type { StyleSpecification } from 'maplibre-gl'
import type { Theme } from '@/lib/theme'

// Free vector basemaps, no key needed (https://openfreemap.org). Light: "positron", muted so
// risk colours stand out. Dark: OpenFreeMap's "dark" is near pure black (#0c0c0c) with roads
// and labels barely visible, so it's re-tinted to the app's blue-slate night palette.

export const STYLE_URL: Record<Theme, string> = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
}

const LAND = '#1b2330'
const WATER = '#111924'
const GREEN = '#1e2834'
const ROAD = '#2c3644'
const CASING = 'rgba(96, 112, 134, 0.55)'
const LABEL = '#93a0b2'
const HALO = 'rgba(16, 21, 27, 0.85)'

type Paint = Record<string, unknown>

/** Paint overrides by layer id. Layers not listed keep the original style. */
export const NIGHT_PAINT: Record<string, Paint> = {
  background: { 'background-color': LAND },
  water: { 'fill-color': WATER },
  waterway: { 'line-color': WATER },
  landcover_ice_shelf: { 'fill-color': '#222b38' },
  landcover_glacier: { 'fill-color': '#222b38' },
  landuse_residential: { 'fill-color': '#1f2734' },
  landcover_wood: { 'fill-color': GREEN },
  landuse_park: { 'fill-color': GREEN },
  building: { 'fill-color': '#232c39' },
  'aeroway-area': { 'fill-color': '#222b38' },
  'aeroway-runway': { 'line-color': ROAD },
  'aeroway-taxiway': { 'line-color': ROAD },
  road_area_pier: { 'fill-color': LAND },
  road_pier: { 'line-color': LAND },
  highway_path: { 'line-color': ROAD },
  highway_minor: { 'line-color': ROAD },
  highway_major_casing: { 'line-color': CASING },
  highway_major_inner: { 'line-color': '#323d4c' },
  highway_major_subtle: { 'line-color': '#303a48' },
  highway_motorway_casing: { 'line-color': CASING },
  highway_motorway_inner: { 'line-color': '#3a4657' },
  highway_motorway_subtle: { 'line-color': '#323d4c' },
  railway: { 'line-color': '#2e3846' },
  railway_minor: { 'line-color': '#2e3846' },
  railway_transit: { 'line-color': '#2e3846' },
  railway_dashline: { 'line-color': LAND },
  railway_minor_dashline: { 'line-color': LAND },
  railway_transit_dashline: { 'line-color': LAND },
  boundary_state: { 'line-color': '#3d4858' },
  'boundary_country_z0-4': { 'line-color': '#55627a' },
  'boundary_country_z5-': { 'line-color': '#55627a' },
  water_name: { 'text-color': '#5f7690', 'text-halo-color': WATER },
  highway_name_other: { 'text-color': '#7f8b9c', 'text-halo-color': HALO },
  highway_name_motorway: { 'text-color': '#8b97a8' },
}

const PLACE_LABEL: Paint = { 'text-color': LABEL, 'text-halo-color': HALO }

/** The dark style with the night palette applied (a new object; the input is left as is). */
export function tintNight(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: style.layers.map((layer) => {
      const override = NIGHT_PAINT[layer.id] ?? (layer.id.startsWith('place_') ? PLACE_LABEL : null)
      if (!override || !('paint' in layer)) return layer
      return { ...layer, paint: { ...layer.paint, ...override } } as typeof layer
    }),
  }
}

const light: Promise<StyleSpecification | string> = Promise.resolve(STYLE_URL.light)
let night: Promise<StyleSpecification | string> | null = null

/** The style to give the map: the light URL, or the tinted dark style (fetched once). Both
 * promises are cached, so React's use() can read them. If the fetch fails, the untinted dark
 * URL still works. */
export function mapStyleFor(theme: Theme): Promise<StyleSpecification | string> {
  if (theme === 'light') return light
  night ??= fetch(STYLE_URL.dark)
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((style: StyleSpecification) => tintNight(style))
    .catch(() => STYLE_URL.dark)
  return night
}
