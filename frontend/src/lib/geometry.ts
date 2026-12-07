import type { Checkpoint, RoutePath } from '@/api/types'

export type LonLat = [number, number]

/** Index of the last element <= value in an ascending array (clamped to [0, n-2]). */
function segmentIndex(values: number[], value: number): number {
  let lo = 0
  let hi = values.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (values[mid] <= value) lo = mid
    else hi = mid
  }
  return Math.min(lo, Math.max(values.length - 2, 0))
}

function interpolate(path: RoutePath, keys: number[], value: number): LonLat {
  const coords = path.coordinates
  if (value <= keys[0]) return coords[0]
  if (value >= keys[keys.length - 1]) return coords[coords.length - 1]
  const i = segmentIndex(keys, value)
  const span = keys[i + 1] - keys[i]
  const t = span > 0 ? (value - keys[i]) / span : 0
  const [x0, y0] = coords[i]
  const [x1, y1] = coords[i + 1]
  return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]
}

/** Where the truck is `seconds` after departure (stays at the ends outside the trip). */
export function positionAtTime(path: RoutePath, seconds: number): LonLat {
  return interpolate(path, path.cum_time_s, seconds)
}

export function pointAtMile(path: RoutePath, mile: number): LonLat {
  return interpolate(path, path.cum_mi, mile)
}

/** Mile boundaries of each checkpoint's stretch (same rule as the backend: halfway between). */
export function coverageBounds(checkpoints: Pick<Checkpoint, 'mile'>[], totalMi: number): number[] {
  const bounds = [0]
  for (let i = 0; i < checkpoints.length - 1; i++) {
    bounds.push((checkpoints[i].mile + checkpoints[i + 1].mile) / 2)
  }
  bounds.push(totalMi)
  return bounds
}

/** The path cut into one polyline per checkpoint stretch, for colouring by risk. */
export function splitByCoverage(path: RoutePath, bounds: number[]): LonLat[][] {
  const pieces: LonLat[][] = []
  const miles = path.cum_mi
  let vertex = 0
  for (let k = 0; k < bounds.length - 1; k++) {
    const start = bounds[k]
    const end = bounds[k + 1]
    const piece: LonLat[] = [pointAtMile(path, start)]
    while (vertex < miles.length && miles[vertex] <= start) vertex++
    while (vertex < miles.length && miles[vertex] < end) {
      piece.push(path.coordinates[vertex])
      vertex++
    }
    piece.push(pointAtMile(path, end))
    pieces.push(piece)
  }
  return pieces
}

export function midpoint(path: RoutePath): LonLat {
  return pointAtMile(path, path.cum_mi[path.cum_mi.length - 1] / 2)
}
