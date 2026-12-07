// Shapes returned by the Django API (see backend/trips/services/plans.py).

export type RiskKey = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel'
export type Interval = 10 | 25 | 50

export interface Place {
  lat: number
  lon: number
  label: string
}

export interface Checkpoint {
  index: number
  mile: number
  lat: number
  lon: number
  eta: number // unix seconds
  covered_mi: number
  level: RiskKey | null // null = weather unavailable
  reason: string
  wind_mph: number | null
  gust_mph: number | null
  rain_in_hr: number | null
  snow_in_hr: number | null
  // Each condition's own level (wind after the load rules). Absent on plans saved before
  // these fields existed.
  wind_level?: RiskKey | null
  rain_level?: RiskKey | null
  snow_level?: RiskKey | null
  load_rule_applied: boolean
}

export interface RoutePath {
  coordinates: [number, number][] // [lon, lat]
  cum_time_s: number[]
  cum_mi: number[]
}

export interface PlanRoute {
  id: string
  road_names: string[]
  distance_mi: number
  duration_s: number
  arrival: number
  miles_by_level: Record<RiskKey | 'unknown', number>
  avg_risk: number | null
  worst_level: RiskKey | null
  checkpoints: Checkpoint[]
  path: RoutePath
  rank: number
  recommended: boolean
  reason: string
}

export interface Bounds {
  west: number
  south: number
  east: number
  north: number
}

export interface PlanInput {
  origin: Place
  destination: Place
  departure_local: string // "YYYY-MM-DDTHH:MM" in `timezone`
  timezone: string
  load_lb: number
  interval_mi: Interval
}

export interface Plan {
  id: string
  created_at: string
  request: PlanInput
  departure: number
  recommended_route_id: string
  no_safe_route: boolean
  warnings: string[]
  bounds: Bounds
  routes: PlanRoute[]
}

export interface Heatmap {
  bounds: Bounds
  width: number
  height: number
  indices: number[] // row-major cell positions inside the corridor; row 0 = north
  cell_km: number
  departure: number
  start: number // unix time of frame 0
  step_s: number
  frames: number
  cells: number
  risk: string // base64 uint8, frame-major; 255 = unknown
  wind_mph: string // base64 uint8; 255 = unknown
  rain_milli_in: string // base64 uint16 LE; 65535 = unknown
  snow_milli_in: string // base64 uint16 LE; 65535 = unknown
}

export interface TimezoneInfo {
  timezone: string
  abbreviation: string
  utc_offset_seconds: number
}

export interface StageTiming {
  name: string
  ms: number
  description: string
}
