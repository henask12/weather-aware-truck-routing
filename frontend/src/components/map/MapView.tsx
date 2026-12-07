import 'maplibre-gl/dist/maplibre-gl.css'
import type { FeatureCollection, LineString, Point } from 'geojson'
import * as maplibregl from 'maplibre-gl'
import type { ImageSource, MapLayerMouseEvent } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { Suspense, use, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import MapGL, {
  Layer,
  Marker,
  NavigationControl,
  Popup,
  Source,
  useMap,
  type MapRef,
} from 'react-map-gl/maplibre'
import type { Checkpoint, Heatmap, Plan, RiskKey } from '@/api/types'
import { LEGEND_OPEN_QUERY } from '@/components/map/MapLegend'
import { RoadShield } from '@/components/RoadShield'
import { formatDuration } from '@/lib/format'
import { coverageBounds, pointAtMile, positionAtTime, splitByCoverage } from '@/lib/geometry'
import { decodeHeatmap, framePosition, renderFrame } from '@/lib/heatmap'
import { mapStyleFor } from '@/lib/mapStyle'
import { riskColor, riskLabel, riskVar } from '@/lib/risk'
import { useTheme, type Theme } from '@/lib/theme'
import { formatEta } from '@/lib/time'
import { useUi } from '@/state/store'

// MapLibre looks for its worker next to its own module, but Vite bundles that module
// somewhere else (node_modules/.vite in dev, a hashed chunk in the build). Point it at
// the file Vite actually serves, and hand this same instance to react-map-gl (mapLib)
// so it doesn't import a second, unconfigured copy.
maplibregl.setWorkerUrl(workerUrl)

// Outlines that separate routes and checkpoints from the basemap.
const HALO: Record<Theme, string> = { light: '#ffffff', dark: '#0d1117' }
const US_VIEW = { longitude: -97.5, latitude: 39, zoom: 3.4 }
// 1x1 transparent PNG: the heatmap source's placeholder until the first frame is drawn.
const BLANK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

interface MapViewProps {
  plan: Plan | null
  heatmap: Heatmap | null
}

type HoverInfo = { routeId: string; checkpoint: Checkpoint }

export default function MapView(props: MapViewProps) {
  const theme = useTheme((s) => s.theme)
  // A theme switch remounts the map with the other basemap (simpler and sturdier than swapping
  // styles under live layers). The camera (kept in the store) and the framed plan survive it.
  const framedPlanIdRef = useRef<string | null>(null)
  return (
    <Suspense fallback={<div className="size-full bg-muted" aria-label="Loading map" />}>
      <ThemedMap key={theme} theme={theme} framedPlanIdRef={framedPlanIdRef} {...props} />
    </Suspense>
  )
}

interface ThemedMapProps extends MapViewProps {
  theme: Theme
  framedPlanIdRef: RefObject<string | null>
}

function ThemedMap({ plan, heatmap, theme, framedPlanIdRef }: ThemedMapProps) {
  const mapStyle = use(mapStyleFor(theme)) // suspends briefly the first time dark is shown
  const mapRef = useRef<MapRef | null>(null)
  const [initialView] = useState(() => useUi.getState().camera ?? US_VIEW)
  const [labelLayerId, setLabelLayerId] = useState<string | undefined>()
  const [hover, setHover] = useState<HoverInfo | null>(null)
  const selectedId = useUi((s) => s.selectedRouteId) ?? plan?.recommended_route_id ?? null
  const hoveredRouteId = useUi((s) => s.hoveredRouteId)
  const heatLayer = useUi((s) => s.heatLayer)
  const focused = useUi((s) => s.focusedCheckpoint)
  const selectRoute = useUi((s) => s.selectRoute)
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)

  const routeFeatures = useMemo(() => buildRouteFeatures(plan, theme), [plan, theme])
  const checkpointFeatures = useMemo(
    () => buildCheckpointFeatures(plan, selectedId, theme),
    [plan, selectedId, theme],
  )

  // Frame the trip whenever a new plan arrives. A plan opened from a link can arrive before
  // the map exists, so wait for both (not for the map's tiles: the camera doesn't need them).
  // The first framing jumps, later ones animate.
  const [mapReady, setMapReady] = useState(false)
  const setMap = useCallback((instance: MapRef | null) => {
    mapRef.current = instance
    setMapReady(instance !== null)
  }, [])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !plan || framedPlanIdRef.current === plan.id) return
    const { west, south, east, north } = plan.bounds
    // Leave room for the time slider (bottom) and the legend (top right). The legend starts
    // open only beside the sidebar; where it spans more than a third of the map, frame below it.
    const width = map.getContainer().clientWidth
    const legendOpen = window.matchMedia(LEGEND_OPEN_QUERY).matches
    const side = width < 640 ? 30 : 70
    const padding = {
      top: legendOpen ? (width < 900 ? 190 : 90) : 56,
      bottom: 175, // the slider card plus its margin
      left: side,
      right: side + 10,
    }
    map.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding, duration: framedPlanIdRef.current ? 900 : 0 },
    )
    framedPlanIdRef.current = plan.id
  }, [plan, mapReady, framedPlanIdRef])

  // Fly to a checkpoint picked in the list.
  const focusedCheckpoint = useMemo(() => {
    if (!plan || !focused) return null
    const route = plan.routes.find((r) => r.id === focused.routeId)
    const checkpoint = route?.checkpoints.find((c) => c.index === focused.index)
    return checkpoint ? { routeId: focused.routeId, checkpoint } : null
  }, [plan, focused])
  // The slider jumps to the truck's arrival there, so the shading and trucks show that moment.
  useEffect(() => {
    if (!focusedCheckpoint || !plan) return
    mapRef.current?.flyTo({
      center: [focusedCheckpoint.checkpoint.lon, focusedCheckpoint.checkpoint.lat],
      zoom: Math.max(mapRef.current.getZoom(), 7),
      duration: 700,
    })
    const { setPlaying, setHours } = useUi.getState()
    setPlaying(false)
    setHours((focusedCheckpoint.checkpoint.eta - plan.departure) / 3600)
  }, [focusedCheckpoint, plan])

  const onLoad = useCallback(() => {
    // Draw the heatmap under the basemap's labels so place names stay readable.
    const layers = mapRef.current?.getMap().getStyle().layers ?? []
    setLabelLayerId(layers.find((layer) => layer.type === 'symbol')?.id)
  }, [])

  // Checkpoints of every route answer hover and click; the selected route's are drawn larger.
  const checkpointAt = useCallback(
    (event: MapLayerMouseEvent): HoverInfo | null => {
      const feature = event.features?.find((f) => f.layer.id === 'checkpoints')
      const route = feature && plan?.routes.find((r) => r.id === feature.properties.route)
      const checkpoint = route?.checkpoints[Number(feature?.properties.index)]
      return route && checkpoint ? { routeId: route.id, checkpoint } : null
    },
    [plan],
  )

  const onMouseMove = useCallback((event: MapLayerMouseEvent) => setHover(checkpointAt(event)), [checkpointAt])

  const onClick = useCallback(
    (event: MapLayerMouseEvent) => {
      const picked = checkpointAt(event)
      if (picked) {
        selectRoute(picked.routeId)
        focusCheckpoint({ routeId: picked.routeId, index: picked.checkpoint.index })
        return
      }
      const route = event.features?.[0]?.properties.route
      if (route) selectRoute(String(route))
    },
    [checkpointAt, selectRoute, focusCheckpoint],
  )

  const popup = hover ?? focusedCheckpoint
  const emphasis = hoveredRouteId ?? selectedId ?? ''

  return (
    <MapGL
      ref={setMap}
      mapLib={maplibregl}
      initialViewState={initialView}
      mapStyle={mapStyle}
      onLoad={onLoad}
      onMoveEnd={(event) => useUi.getState().setCamera(event.viewState)}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setHover(null)}
      onClick={onClick}
      interactiveLayerIds={plan ? ['route-hit', 'checkpoints'] : []}
      cursor={hover ? 'pointer' : undefined}
      style={{ width: '100%', height: '100%' }}
      attributionControl={{ compact: true }}
    >
      <NavigationControl position="top-left" showCompass={false} />

      {heatmap && heatLayer !== 'off' && (
        <Source
          id="heat"
          type="image"
          url={BLANK_PNG}
          coordinates={[
            [heatmap.bounds.west, heatmap.bounds.north],
            [heatmap.bounds.east, heatmap.bounds.north],
            [heatmap.bounds.east, heatmap.bounds.south],
            [heatmap.bounds.west, heatmap.bounds.south],
          ]}
        >
          <Layer
            id="heat"
            type="raster"
            beforeId={labelLayerId}
            paint={{ 'raster-opacity': 0.85, 'raster-resampling': 'linear', 'raster-fade-duration': 0 }}
          />
        </Source>
      )}
      {heatmap && heatLayer !== 'off' && <HeatmapPainter heatmap={heatmap} theme={theme} />}

      {plan && (
        <Source id="routes" type="geojson" data={routeFeatures}>
          <Layer
            id="route-casing"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['case', ['==', ['get', 'route'], emphasis], 2, 1] }}
            paint={{
              'line-color': HALO[theme],
              'line-width': ['case', ['==', ['get', 'route'], emphasis], 10, 6],
              'line-opacity': ['case', ['==', ['get', 'route'], emphasis], 1, 0.7],
            }}
          />
          <Layer
            id="route-line"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['case', ['==', ['get', 'route'], emphasis], 2, 1] }}
            paint={{
              'line-color': ['get', 'color'],
              'line-width': ['case', ['==', ['get', 'route'], emphasis], 6, 3],
              'line-opacity': ['case', ['==', ['get', 'route'], emphasis], 1, 0.55],
            }}
          />
          {/* Wide invisible line: easier to click a route. */}
          <Layer id="route-hit" type="line" paint={{ 'line-width': 16, 'line-opacity': 0 }} />
        </Source>
      )}

      {plan && (
        <Source id="checkpoints" type="geojson" data={checkpointFeatures}>
          <Layer
            id="checkpoints"
            type="circle"
            layout={{ 'circle-sort-key': ['case', ['get', 'selected'], 1, 0] }}
            paint={{
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                4,
                ['case', ['get', 'selected'], 3.5, 2],
                8,
                ['case', ['get', 'selected'], 6, 3.5],
              ],
              'circle-color': ['get', 'color'],
              'circle-opacity': ['case', ['get', 'selected'], 1, 0.8],
              'circle-stroke-color': HALO[theme],
              'circle-stroke-width': ['case', ['get', 'selected'], 1.5, 1],
            }}
          />
        </Source>
      )}

      {plan && <Endpoints plan={plan} />}
      {plan && <RouteChips plan={plan} selectedId={selectedId} />}
      {plan && <TruckMarkers plan={plan} selectedId={selectedId} />}

      {popup && plan && (
        <Popup
          longitude={popup.checkpoint.lon}
          latitude={popup.checkpoint.lat}
          closeButton={!hover}
          closeOnClick={false}
          onClose={() => focusCheckpoint(null)}
          offset={10}
          maxWidth="300px"
        >
          <CheckpointDetails
            routeId={popup.routeId}
            recommended={popup.routeId === plan.recommended_route_id}
            checkpoint={popup.checkpoint}
            timeZone={plan.request.timezone}
          />
        </Popup>
      )}
    </MapGL>
  )
}

function buildRouteFeatures(plan: Plan | null, theme: Theme): FeatureCollection<LineString> {
  const features: FeatureCollection<LineString>['features'] = []
  for (const route of plan?.routes ?? []) {
    const pieces = splitByCoverage(route.path, coverageBounds(route.checkpoints, route.distance_mi))
    pieces.forEach((coordinates, i) => {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { route: route.id, color: riskColor(route.checkpoints[i]?.level ?? null, theme) },
      })
    })
  }
  return { type: 'FeatureCollection', features }
}

function buildCheckpointFeatures(
  plan: Plan | null,
  selectedId: string | null,
  theme: Theme,
): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: (plan?.routes ?? []).flatMap((route) =>
      route.checkpoints.map((cp) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [cp.lon, cp.lat] },
        properties: {
          route: route.id,
          index: cp.index,
          color: riskColor(cp.level, theme),
          selected: route.id === selectedId,
        },
      })),
    ),
  }
}

function CheckpointDetails({
  routeId,
  recommended,
  checkpoint: cp,
  timeZone,
}: {
  routeId: string
  recommended: boolean
  checkpoint: Checkpoint
  timeZone: string
}) {
  const hasWeather = cp.wind_mph !== null
  const elevated = cp.level !== null && cp.level !== 'low'
  return (
    <div className="w-64 space-y-2.5 text-sm">
      <div className="flex items-start justify-between gap-3 pr-4">
        <div className="min-w-0">
          <p className="font-semibold">
            Route {routeId}, mile {Math.round(cp.mile)}
          </p>
          {recommended && <p className="text-xs font-semibold text-primary">Recommended route</p>}
        </div>
        <LevelPill level={cp.level} />
      </div>

      <p className="rounded-md bg-muted px-2.5 py-1.5">
        <span className="block text-xs text-muted-foreground">Truck arrives</span>
        <span className="font-semibold">{formatEta(cp.eta, timeZone)}</span>
      </p>

      {hasWeather ? (
        <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 text-xs">
          <ConditionRow
            label="Wind"
            value={`${round1(cp.wind_mph)} mph${cp.gust_mph !== null ? `, gusts ${round1(cp.gust_mph)}` : ''}`}
            level={cp.wind_level}
          />
          <ConditionRow label="Rain" value={amount(cp.rain_in_hr)} level={cp.rain_level} />
          <ConditionRow label="Snow" value={amount(cp.snow_in_hr)} level={cp.snow_level} />
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">No forecast for this time and place.</p>
      )}

      {cp.load_rule_applied ? (
        <p className="rounded-md border border-risk-severe/40 bg-risk-severe/10 px-2.5 py-1.5 text-xs font-semibold">
          {cp.reason}
        </p>
      ) : (
        <p className={elevated ? 'text-xs' : 'text-xs text-muted-foreground'}>
          {elevated ? cp.reason : hasWeather ? 'All conditions below the Moderate thresholds.' : ''}
        </p>
      )}
    </div>
  )
}

function ConditionRow({ label, value, level }: { label: string; value: string; level?: RiskKey | null }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
      <dd className="justify-self-end">
        {level !== undefined && (
          <span className="inline-flex items-center gap-1 font-semibold">
            <span className="size-2 rounded-full" style={{ background: riskVar(level) }} aria-hidden />
            {riskLabel(level)}
          </span>
        )}
      </dd>
    </>
  )
}

/** The checkpoint's overall level as a filled pill: the one thing to read first. White text
 * only where it keeps a 4.5:1 contrast (the deep light-theme red and purple). */
function LevelPill({ level }: { level: RiskKey | null }) {
  const theme = useTheme((s) => s.theme)
  const whiteText = theme === 'light' && (level === 'severe' || level === 'no_travel')
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap"
      style={{ background: riskVar(level), color: whiteText ? '#ffffff' : '#111820' }}
    >
      {riskLabel(level)}
    </span>
  )
}

function round1(value: number | null): string {
  return value === null ? '?' : String(Math.round(value * 10) / 10)
}

function amount(inches: number | null): string {
  if (inches === null) return '?'
  return inches === 0 ? 'none' : `${inches} in/hr`
}

function Endpoints({ plan }: { plan: Plan }) {
  const { origin, destination } = plan.request
  return (
    <>
      <Marker longitude={origin.lon} latitude={origin.lat} anchor="center">
        <span
          className="block size-4 rounded-full border-[3px] border-ink bg-white shadow"
          title={`Start: ${origin.label}`}
          aria-label={`Start: ${origin.label}`}
        />
      </Marker>
      <Marker longitude={destination.lon} latitude={destination.lat} anchor="center">
        <span
          className="block size-4 rounded-sm border-[3px] border-white bg-ink shadow"
          title={`Destination: ${destination.label}`}
          aria-label={`Destination: ${destination.label}`}
        />
      </Marker>
    </>
  )
}

/** Route summaries on the map itself, placed at different points so they don't stack. */
function RouteChips({ plan, selectedId }: { plan: Plan; selectedId: string | null }) {
  const selectRoute = useUi((s) => s.selectRoute)
  const placements = [0.5, 0.36, 0.64]
  return (
    <>
      {plan.routes.map((route, i) => {
        const [lon, lat] = pointAtMile(route.path, route.distance_mi * placements[i % placements.length])
        const selected = route.id === selectedId
        return (
          <Marker key={route.id} longitude={lon} latitude={lat} anchor="bottom" offset={[0, -8]}>
            <button
              type="button"
              onClick={() => selectRoute(route.id)}
              className={`flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs text-foreground shadow-md ${
                selected ? 'border-primary ring-2 ring-primary/30' : 'border-border'
              }`}
              style={{ borderLeft: `4px solid ${riskVar(route.worst_level)}` }}
              aria-label={`Route ${route.id}: ${formatDuration(route.duration_s)}, worst risk ${route.worst_level ?? 'unknown'}`}
            >
              <span className="font-bold">{route.id}</span>
              {route.road_names[0] && (
                <span className="hidden sm:inline-flex">
                  <RoadShield name={route.road_names[0]} />
                </span>
              )}
              <span className="font-semibold">{formatDuration(route.duration_s)}</span>
              {route.recommended && <span className="text-primary">Best</span>}
            </button>
          </Marker>
        )
      })}
    </>
  )
}

/** One marker per route at the slider's time: where the truck is then. */
function TruckMarkers({ plan, selectedId }: { plan: Plan; selectedId: string | null }) {
  const hours = useUi((s) => s.hours)
  const seconds = hours * 3600
  return (
    <>
      {plan.routes.map((route) => {
        const [lon, lat] = positionAtTime(route.path, seconds)
        const arrived = seconds >= route.duration_s
        const selected = route.id === selectedId
        return (
          <Marker key={route.id} longitude={lon} latitude={lat} anchor="center" style={{ zIndex: selected ? 3 : 2 }}>
            <span
              className={`grid place-items-center rounded-full border-2 border-white font-bold text-white shadow-md ${
                selected ? 'size-7 text-xs' : 'size-5 text-[10px] opacity-80'
              }`}
              style={{ background: arrived ? '#5b6675' : 'var(--interstate)' }}
              title={`Route ${route.id} truck ${arrived ? '(arrived)' : `at +${hours.toFixed(1)} h`}`}
            >
              {route.id}
            </span>
          </Marker>
        )
      })}
    </>
  )
}

/** Repaints the heatmap image whenever the slider or the layer changes. */
function HeatmapPainter({ heatmap, theme }: { heatmap: Heatmap; theme: Theme }) {
  const { current: map } = useMap()
  const hours = useUi((s) => s.hours)
  const layer = useUi((s) => s.heatLayer)
  const decoded = useMemo(() => decodeHeatmap(heatmap), [heatmap])
  const pixels = useMemo(() => new ImageData(heatmap.width, heatmap.height), [heatmap])

  useEffect(() => {
    if (!map || layer === 'off') return
    renderFrame(decoded, layer, framePosition(heatmap, heatmap.departure + hours * 3600), pixels.data, theme)
    let frame = 0
    const draw = () => {
      const source = map.getSource('heat') as ImageSource | undefined
      if (source) source.updateImage({ image: pixels })
      else frame = requestAnimationFrame(draw) // source not added yet: try next frame
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [map, decoded, pixels, heatmap, hours, layer, theme])

  return null
}
