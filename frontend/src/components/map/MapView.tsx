import 'maplibre-gl/dist/maplibre-gl.css'
import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import { BedDouble, Coffee } from 'lucide-react'
import CircularProgress from '@mui/material/CircularProgress'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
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
import { LEGEND_OPEN_QUERY, MapLegend } from '@/components/map/MapLegend'
import { TimeSlider } from '@/components/map/TimeSlider'
import { RoadShield } from '@/components/RoadShield'
import { formatDuration } from '@/lib/format'
import { coverageBounds, pointAtMile, positionAtTime, splitByCoverage } from '@/lib/geometry'
import { DEFAULT_SCALE_RULES, decodeHeatmap, framePosition, renderFrame, type ScaleRules } from '@/lib/heatmap'
import { mapStyleFor } from '@/lib/mapStyle'
import { riskColor, riskLabel, riskVar } from '@/lib/risk'
import { useResolvedTheme, type Theme } from '@/lib/theme'
import { formatEta } from '@/lib/time'
import { useUi } from '@/state/store'
import { floating, tint } from '@/theme'

// MapLibre looks for its worker next to its own module, but Vite bundles that module
// somewhere else (node_modules/.vite in dev, a hashed chunk in the build). Point it at
// the file Vite actually serves, and hand this same instance to react-map-gl (mapLib)
// so it doesn't import a second, unconfigured copy.
maplibregl.setWorkerUrl(workerUrl)

// Outlines that separate routes and checkpoints from the basemap.
const HALO: Record<Theme, string> = { light: '#ffffff', dark: '#0d1117' }
// Truck markers: Interstate blue on the road, slate grey once arrived (same in both themes).
const TRUCK_COLOR = '#1f4e9c'
const ARRIVED_COLOR = '#5b6675'
const MAP_FALLBACK = <Box sx={{ width: 1, height: 1, bgcolor: 'muted' }} aria-label="Loading map" />
// Read by screen readers, not shown.
const SR_ONLY = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const
const US_VIEW = { longitude: -97.5, latitude: 39, zoom: 3.4 }
// 1x1 transparent PNG: the heatmap source's placeholder until the first frame is drawn.
const BLANK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

interface MapViewProps {
  plan: Plan | null
  heatmap: Heatmap | null
}

interface MapAreaProps extends MapViewProps {
  heatmapLoading: boolean
}

type HoverInfo = { routeId: string; checkpoint: Checkpoint }

/** The map with its legend and time slider on top. */
export default function MapView({ plan, heatmap, heatmapLoading }: MapAreaProps) {
  const theme = useResolvedTheme()
  // A theme switch remounts the map with the other basemap (simpler and sturdier than swapping
  // styles under live layers). The camera (kept in the store) and the framed plan survive it,
  // and so do the overlays, which sit outside the remounted part.
  const framedPlanIdRef = useRef<string | null>(null)
  return (
    <>
      <Suspense fallback={MAP_FALLBACK}>
        <ThemedMap key={theme} theme={theme} framedPlanIdRef={framedPlanIdRef} plan={plan} heatmap={heatmap} />
      </Suspense>
      {plan && (
        <Stack sx={{ position: 'absolute', top: 12, right: 12, alignItems: 'flex-end' }}>
          <MapLegend hasHeatmap={Boolean(heatmap)} rules={plan.rules} />
          {heatmapLoading && (
            <Paper
              variant="outlined"
              role="status"
              sx={{ ...floating, mt: 1, px: 1.5, py: 1, display: 'flex', alignItems: 'center', gap: 1, typography: 'caption' }}
            >
              <CircularProgress size={14} thickness={5} /> Loading the 48-hour weather shading…
            </Paper>
          )}
        </Stack>
      )}
      {plan && (
        <Box
          sx={{
            position: 'absolute',
            bottom: 28,
            left: { xs: 8, sm: 12, md: 'auto' },
            right: { xs: 8, sm: 12, md: 56 },
            width: { md: 'min(560px, calc(100% - 7rem))' },
          }}
        >
          <TimeSlider plan={plan} />
        </Box>
      )}
    </>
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
      {heatmap && heatLayer !== 'off' && (
        <HeatmapPainter heatmap={heatmap} theme={theme} rules={plan?.rules ?? DEFAULT_SCALE_RULES} />
      )}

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
      {plan && <StopMarkers plan={plan} selectedId={selectedId} />}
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
    <Box sx={{ width: 256, typography: 'body2', '& > * + *': { mt: 1.25 } }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5, pr: 2 }}>
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ fontWeight: 600 }}>
            Route {routeId}, mile {Math.round(cp.mile)}
          </Box>
          {recommended && <Box sx={{ typography: 'caption', fontWeight: 600, color: 'primary.main' }}>Recommended route</Box>}
        </Box>
        <LevelPill level={cp.level} />
      </Box>

      <Box sx={{ borderRadius: 1, bgcolor: 'muted', px: 1.25, py: 0.75 }}>
        <Box sx={{ typography: 'caption', color: 'text.secondary' }}>Truck arrives</Box>
        <Box sx={{ fontWeight: 600 }}>{formatEta(cp.eta, timeZone)}</Box>
      </Box>

      {hasWeather ? (
        <Box
          component="dl"
          sx={{
            m: 0,
            display: 'grid',
            gridTemplateColumns: 'auto 1fr auto',
            alignItems: 'center',
            columnGap: 1.5,
            rowGap: 0.5,
            typography: 'caption',
            '& dd': { m: 0 },
          }}
        >
          <ConditionRow
            label="Wind"
            value={`${round1(cp.wind_mph)} mph${cp.gust_mph !== null ? `, gusts ${round1(cp.gust_mph)}` : ''}`}
            level={cp.wind_level}
          />
          <ConditionRow label="Rain" value={amount(cp.rain_in_hr)} level={cp.rain_level} />
          <ConditionRow label="Snow" value={amount(cp.snow_in_hr)} level={cp.snow_level} />
        </Box>
      ) : (
        <Box sx={{ typography: 'caption', color: 'text.secondary' }}>No forecast for this time and place.</Box>
      )}

      {cp.load_rule_applied ? (
        <Box
          sx={{
            borderRadius: 1,
            border: 1,
            borderColor: tint(riskVar('severe'), 40),
            bgcolor: tint(riskVar('severe'), 10),
            px: 1.25,
            py: 0.75,
            typography: 'caption',
            fontWeight: 600,
          }}
        >
          {cp.reason}
        </Box>
      ) : (
        <Box sx={{ typography: 'caption', color: elevated ? 'text.primary' : 'text.secondary' }}>
          {elevated ? cp.reason : hasWeather ? 'All conditions below the Moderate thresholds.' : ''}
        </Box>
      )}
    </Box>
  )
}

function ConditionRow({ label, value, level }: { label: string; value: string; level?: RiskKey | null }) {
  return (
    <>
      <Box component="dt" sx={{ color: 'text.secondary' }}>
        {label}
      </Box>
      <dd>{value}</dd>
      <Box component="dd" sx={{ justifySelf: 'end' }}>
        {level !== undefined && (
          <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontWeight: 600 }}>
            <Box component="span" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: riskVar(level) }} />
            {riskLabel(level)}
          </Box>
        )}
      </Box>
    </>
  )
}

/** The checkpoint's overall level as a filled pill: the one thing to read first. White text
 * only where it keeps a 4.5:1 contrast (the deep light-theme red and purple). */
function LevelPill({ level }: { level: RiskKey | null }) {
  const theme = useResolvedTheme()
  const whiteText = theme === 'light' && (level === 'severe' || level === 'no_travel')
  return (
    <Box
      component="span"
      sx={{
        flexShrink: 0,
        borderRadius: 999,
        px: 1,
        py: 0.25,
        typography: 'caption',
        fontWeight: 700,
        whiteSpace: 'nowrap',
        bgcolor: riskVar(level),
        color: whiteText ? '#ffffff' : '#111820',
      }}
    >
      {riskLabel(level)}
    </Box>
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
        <Box
          title={`Start: ${origin.label}`}
          aria-label={`Start: ${origin.label}`}
          role="img"
          sx={{ width: 16, height: 16, borderRadius: '50%', border: 3, borderColor: 'ink', bgcolor: '#fff', boxShadow: 1 }}
        />
      </Marker>
      <Marker longitude={destination.lon} latitude={destination.lat} anchor="center">
        <Box
          title={`Destination: ${destination.label}`}
          aria-label={`Destination: ${destination.label}`}
          role="img"
          sx={{ width: 16, height: 16, borderRadius: '3px', border: 3, borderColor: '#fff', bgcolor: 'ink', boxShadow: 1 }}
        />
      </Marker>
    </>
  )
}

/** The driver's required stops (30-min breaks, 10-h rests), where the truck waits. */
function StopMarkers({ plan, selectedId }: { plan: Plan; selectedId: string | null }) {
  const tz = plan.request.timezone
  return (
    <>
      {plan.routes.flatMap((route) =>
        (route.stops ?? []).map((stop) => {
          const selected = route.id === selectedId
          const label = `Route ${route.id}: ${stop.kind === 'rest' ? '10-hour rest' : '30-minute break'} at mile ${Math.round(stop.mile)}, ${formatEta(stop.arrive, tz)} to ${formatEta(stop.leave, tz)}`
          const Icon = stop.kind === 'rest' ? BedDouble : Coffee
          return (
            <Marker key={`${route.id}-${stop.arrive}`} longitude={stop.lon} latitude={stop.lat} anchor="center">
              <Box
                title={label}
                aria-label={label}
                role="img"
                sx={{
                  display: 'grid',
                  placeItems: 'center',
                  width: selected ? 24 : 18,
                  height: selected ? 24 : 18,
                  borderRadius: '6px',
                  border: 2,
                  borderColor: '#fff',
                  bgcolor: 'ink',
                  color: 'background.paper',
                  boxShadow: 1,
                  opacity: selected ? 1 : 0.7,
                }}
              >
                <Icon size={selected ? 13 : 10} aria-hidden />
              </Box>
            </Marker>
          )
        }),
      )}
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
            <ButtonBase
              onClick={() => selectRoute(route.id)}
              aria-pressed={selected}
              sx={{
                gap: 0.75,
                px: 1,
                py: 0.5,
                borderRadius: 1.5,
                border: 1,
                borderLeft: `4px solid ${riskVar(route.worst_level)}`,
                borderColor: selected ? 'primary.main' : 'divider',
                bgcolor: 'background.paper',
                color: 'text.primary',
                typography: 'caption',
                lineHeight: 1.4,
                boxShadow: selected
                  ? `0 0 0 3px ${tint('var(--mui-palette-primary-main)', 30)}, 0 4px 12px rgb(12 16 22 / 0.2)`
                  : '0 4px 12px rgb(12 16 22 / 0.2)',
              }}
            >
              <Box component="span" sx={SR_ONLY}>
                Route{' '}
              </Box>
              <Box component="span" sx={{ fontWeight: 700 }}>
                {route.id}
              </Box>
              {route.road_names[0] && (
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                  <RoadShield name={route.road_names[0]} />
                </Box>
              )}
              <Box component="span" sx={{ fontWeight: 600 }}>
                {formatDuration(route.duration_s)}
              </Box>
              {route.recommended && (
                <Box component="span" sx={{ color: 'primary.main', fontWeight: 600 }}>
                  Best
                </Box>
              )}
              <Box component="span" sx={SR_ONLY}>
                , worst risk {riskLabel(route.worst_level)}
              </Box>
            </ButtonBase>
          </Marker>
        )
      })}
    </>
  )
}

// Plain inline styles: these markers re-render on every animation frame while the slider plays.
const truckStyle = {
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  border: '2px solid #fff',
  color: '#fff',
  fontWeight: 700,
  boxShadow: '0 2px 6px rgb(0 0 0 / 0.35)',
} as const
const truckSelected = { width: 28, height: 28, fontSize: 12 }
const truckOther = { width: 20, height: 20, fontSize: 10, opacity: 0.8 }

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
              style={{
                ...truckStyle,
                ...(selected ? truckSelected : truckOther),
                background: arrived ? ARRIVED_COLOR : TRUCK_COLOR,
              }}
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
function HeatmapPainter({ heatmap, theme, rules }: { heatmap: Heatmap; theme: Theme; rules: ScaleRules }) {
  const { current: map } = useMap()
  const hours = useUi((s) => s.hours)
  const layer = useUi((s) => s.heatLayer)
  const decoded = useMemo(() => decodeHeatmap(heatmap), [heatmap])
  const pixels = useMemo(() => new ImageData(heatmap.width, heatmap.height), [heatmap])

  useEffect(() => {
    if (!map || layer === 'off') return
    renderFrame(decoded, layer, framePosition(heatmap, heatmap.departure + hours * 3600), pixels.data, theme, rules)
    let frame = 0
    const draw = () => {
      const source = map.getSource('heat') as ImageSource | undefined
      if (source) source.updateImage({ image: pixels })
      else frame = requestAnimationFrame(draw) // source not added yet: try next frame
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [map, decoded, pixels, heatmap, hours, layer, theme, rules])

  return null
}
