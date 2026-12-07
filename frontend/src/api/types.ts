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

/** A stop the driver's hours of service require: a 30-minute break or a 10-hour rest. */
export interface DriverStop {
  kind: 'break' | 'rest'
  mile: number
  lat: number
  lon: number
  arrive: number // unix seconds
  leave: number
}

export interface PlanRoute {
  id: string
  road_names: string[]
  distance_mi: number
  duration_s: number // clock time: driving plus the driver's required stops
  drive_s?: number // driving alone (absent on plans saved before stops were modelled)
  arrival: number
  stops?: DriverStop[]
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

/** The best route if the truck left `offset_h` hours later, re-scored on the same forecasts. */
export interface DepartureOption {
  offset_h: number
  departure: number // unix seconds
  route_id: string
  arrival: number
  worst_level: RiskKey | null
  miles: { moderate: number; high: number; severe: number; no_travel: number }
  unknown_mi: number
}

export interface Plan {
  rules?: RiskRules // absent on plans saved before rules were stored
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

/** The thresholds a plan was scored with (and GET /api/rules: the server's current rules).
 * Each tuple holds the lower edges of Moderate, High, Severe and No Travel. */
export interface RiskRules {
  wind_mph: [number, number, number, number]
  rain_in_hr: [number, number, number, number]
  snow_in_hr: [number, number, number, number]
  load_no_travel_lb: number
  load_severe_lb: number
  ranking: string[]
}

export interface Health {
  status: string
  routing_configured: boolean
  features: { briefing: boolean }
}

export interface Briefing {
  text: string
  model: string
  created_at: string
}

interface Percentiles {
  p50: number
  p90: number
}

export interface Stats {
  generated_at: string
  total_plans: number
  sample: number
  per_day: { date: string; plans: number }[]
  weather_changed_pick: { count: number; share: number }
  load_rule_plans: number
  no_safe_route_plans: number
  routes_found: Record<string, number>
  recommended_worst_level: Record<RiskKey | 'unknown', number>
  planning_ms: {
    routing: Percentiles | null
    weather: Percentiles | null
    scoring: Percentiles | null
    total: Percentiles | null
    sample: number
  }
  top_trips: { origin: string; destination: string; plans: number }[]
}
