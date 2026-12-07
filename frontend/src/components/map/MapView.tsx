import 'maplibre-gl/dist/maplibre-gl.css'
import type { FeatureCollection, LineString, Point } from 'geojson'
import * as maplibregl from 'maplibre-gl'
import type { ImageSource, MapLayerMouseEvent } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MapGL, { Layer, Marker, NavigationControl, Popup, Source, useMap, type MapRef } from 'react-map-gl/maplibre'
import type { Checkpoint, Heatmap, Plan, PlanRoute } from '@/api/types'
import { LevelTag } from '@/components/LevelTag'
import { RoadShield } from '@/components/RoadShield'
import { formatDuration } from '@/lib/format'
import { coverageBounds, pointAtMile, positionAtTime, splitByCoverage } from '@/lib/geometry'
import { decodeHeatmap, framePosition, renderFrame } from '@/lib/heatmap'
import { riskColor } from '@/lib/risk'
import { formatEta } from '@/lib/time'
import { useUi } from '@/state/store'

// MapLibre looks for its worker next to its own module, but Vite bundles that module
// somewhere else (node_modules/.vite in dev, a hashed chunk in the build). Point it at
// the file Vite actually serves, and hand this same instance to react-map-gl (mapLib)
// so it doesn't import a second, unconfigured copy.
maplibregl.setWorkerUrl(workerUrl)

// Free vector basemap, no key needed (https://openfreemap.org). Muted so risk colours stand out.
const MAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const US_VIEW = { longitude: -97.5, latitude: 39, zoom: 3.4 }
// 1x1 transparent PNG: the heatmap source's placeholder until the first frame is drawn.
const BLANK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

interface MapViewProps {
  plan: Plan | null
  heatmap: Heatmap | null
}

type HoverInfo = { routeId: string; checkpoint: Checkpoint }

export default function MapView({ plan, heatmap }: MapViewProps) {
  const mapRef = useRef<MapRef | null>(null)
  const [labelLayerId, setLabelLayerId] = useState<string | undefined>()
  const [hover, setHover] = useState<HoverInfo | null>(null)
  const selectedId = useUi((s) => s.selectedRouteId) ?? plan?.recommended_route_id ?? null
  const hoveredRouteId = useUi((s) => s.hoveredRouteId)
  const heatLayer = useUi((s) => s.heatLayer)
  const focused = useUi((s) => s.focusedCheckpoint)
  const selectRoute = useUi((s) => s.selectRoute)
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)

  const routeFeatures = useMemo(() => buildRouteFeatures(plan), [plan])
  const selectedRoute = plan?.routes.find((r) => r.id === selectedId) ?? null
  const checkpointFeatures = useMemo(() => buildCheckpointFeatures(selectedRoute), [selectedRoute])

  // Frame the trip whenever a new plan arrives. A plan opened from a link can arrive before
  // the map exists, so wait for both (not for the map's tiles: the camera doesn't need them).
  // The first framing jumps, later ones animate.
  const [mapReady, setMapReady] = useState(false)
  const setMap = useCallback((instance: MapRef | null) => {
    mapRef.current = instance
    setMapReady(instance !== null)
  }, [])
  const framed = useRef(false)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !plan) return
    const { west, south, east, north } = plan.bounds
    const narrow = map.getContainer().clientWidth < 640
    map.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      {
        // Leave room for the legend (top right) and the time slider (bottom).
        padding: narrow ? { top: 50, bottom: 150, left: 30, right: 40 } : { top: 90, bottom: 170, left: 70, right: 90 },
        duration: framed.current ? 900 : 0,
      },
    )
    framed.current = true
  }, [plan, mapReady])

  // Fly to a checkpoint picked in the list.
  const focusedCheckpoint = useMemo(() => {
    if (!plan || !focused) return null
    const route = plan.routes.find((r) => r.id === focused.routeId)
    const checkpoint = route?.checkpoints.find((c) => c.index === focused.index)
    return checkpoint ? { routeId: focused.routeId, checkpoint } : null
  }, [plan, focused])
  useEffect(() => {
    if (!focusedCheckpoint) return
    mapRef.current?.flyTo({
      center: [focusedCheckpoint.checkpoint.lon, focusedCheckpoint.checkpoint.lat],
      zoom: Math.max(mapRef.current.getZoom(), 7),
      duration: 700,
    })
  }, [focusedCheckpoint])

  const onLoad = useCallback(() => {
    // Draw the heatmap under the basemap's labels so place names stay readable.
    const layers = mapRef.current?.getMap().getStyle().layers ?? []
    setLabelLayerId(layers.find((layer) => layer.type === 'symbol')?.id)
  }, [])

  const onMouseMove = useCallback(
    (event: MapLayerMouseEvent) => {
      const feature = event.features?.find((f) => f.layer.id === 'checkpoints')
      if (feature && selectedRoute) {
        const checkpoint = selectedRoute.checkpoints[Number(feature.properties.index)]
        setHover(checkpoint ? { routeId: selectedRoute.id, checkpoint } : null)
      } else {
        setHover(null)
      }
    },
    [selectedRoute],
  )

  const onClick = useCallback(
    (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature) return
      if (feature.layer.id === 'checkpoints' && selectedRoute) {
        focusCheckpoint({ routeId: selectedRoute.id, index: Number(feature.properties.index) })
      } else if (feature.properties.route) {
        selectRoute(String(feature.properties.route))
      }
    },
    [selectRoute, focusCheckpoint, selectedRoute],
  )

  const popup = hover ?? focusedCheckpoint
  const emphasis = hoveredRouteId ?? selectedId ?? ''

  return (
    <MapGL
      ref={setMap}
      mapLib={maplibregl}
      initialViewState={US_VIEW}
      mapStyle={MAP_STYLE}
      onLoad={onLoad}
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
      {heatmap && heatLayer !== 'off' && <HeatmapPainter heatmap={heatmap} />}

      {plan && (
        <Source id="routes" type="geojson" data={routeFeatures}>
          <Layer
            id="route-casing"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['case', ['==', ['get', 'route'], emphasis], 2, 1] }}
            paint={{
              'line-color': '#ffffff',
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

      {selectedRoute && (
        <Source id="checkpoints" type="geojson" data={checkpointFeatures}>
          <Layer
            id="checkpoints"
            type="circle"
            paint={{
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 8, 6],
              'circle-color': ['get', 'color'],
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 1.5,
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
          maxWidth="280px"
        >
          <CheckpointDetails routeId={popup.routeId} checkpoint={popup.checkpoint} timeZone={plan.request.timezone} />
        </Popup>
      )}
    </MapGL>
  )
}

function buildRouteFeatures(plan: Plan | null): FeatureCollection<LineString> {
  const features: FeatureCollection<LineString>['features'] = []
  for (const route of plan?.routes ?? []) {
    const pieces = splitByCoverage(route.path, coverageBounds(route.checkpoints, route.distance_mi))
    pieces.forEach((coordinates, i) => {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { route: route.id, color: riskColor(route.checkpoints[i]?.level ?? null) },
      })
    })
  }
  return { type: 'FeatureCollection', features }
}

function buildCheckpointFeatures(route: PlanRoute | null): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: (route?.checkpoints ?? []).map((cp) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [cp.lon, cp.lat] },
      properties: { index: cp.index, color: riskColor(cp.level) },
    })),
  }
}

function CheckpointDetails({ routeId, checkpoint, timeZone }: { routeId: string; checkpoint: Checkpoint; timeZone: string }) {
  const cp = checkpoint
  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex items-center justify-between gap-4">
        <span className="font-semibold">
          Route {routeId}, mile {Math.round(cp.mile)}
        </span>
        <LevelTag level={cp.level} />
      </div>
      <p>Truck arrives {formatEta(cp.eta, timeZone)}</p>
      {cp.wind_mph !== null && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-muted-foreground">
          <dt>Wind</dt>
          <dd>
            {cp.wind_mph} mph{cp.gust_mph !== null && `, gusts ${cp.gust_mph} mph`}
          </dd>
          <dt>Rain</dt>
          <dd>{cp.rain_in_hr} in/hr</dd>
          <dt>Snow</dt>
          <dd>{cp.snow_in_hr} in/hr</dd>
        </dl>
      )}
      <p className="text-xs">{cp.reason}</p>
    </div>
  )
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
              className={`flex items-center gap-1.5 rounded-md border bg-white px-2 py-1 text-xs shadow-md ${
                selected ? 'border-primary ring-2 ring-primary/30' : 'border-border'
              }`}
              style={{ borderLeft: `4px solid ${riskColor(route.worst_level)}` }}
              aria-label={`Route ${route.id}: ${formatDuration(route.duration_s)}, worst risk ${route.worst_level ?? 'unknown'}`}
            >
              <span className="font-bold">{route.id}</span>
              {route.road_names[0] && <RoadShield name={route.road_names[0]} />}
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
function HeatmapPainter({ heatmap }: { heatmap: Heatmap }) {
  const { current: map } = useMap()
  const hours = useUi((s) => s.hours)
  const layer = useUi((s) => s.heatLayer)
  const decoded = useMemo(() => decodeHeatmap(heatmap), [heatmap])
  const pixels = useMemo(() => new ImageData(heatmap.width, heatmap.height), [heatmap])

  useEffect(() => {
    if (!map || layer === 'off') return
    renderFrame(decoded, layer, framePosition(heatmap, heatmap.departure + hours * 3600), pixels.data)
    let frame = 0
    const draw = () => {
      const source = map.getSource('heat') as ImageSource | undefined
      if (source) source.updateImage({ image: pixels })
      else frame = requestAnimationFrame(draw) // source not added yet: try next frame
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [map, decoded, pixels, heatmap, hours, layer])

  return null
}
