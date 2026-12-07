import type { Heatmap, Place, Plan, PlanInput, StageTiming, TimezoneInfo } from './types'

/** Every API error has this shape: {"error": code, "detail": message, "fields"?: {...}}. */
export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly fields: Record<string, unknown>

  constructor(status: number, code: string, detail: string, fields: Record<string, unknown> = {}) {
    super(detail)
    this.status = status
    this.code = code
    this.fields = fields
  }

  /** Field errors flattened to readable lines, e.g. "departure_local: Departure is in the past." */
  fieldMessages(): string[] {
    return Object.entries(this.fields).flatMap(([field, value]) => flatten(value).map((m) => `${field}: ${m}`))
  }
}

function flatten(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(flatten)
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => flatten(inner).map((m) => `${key}: ${m}`))
  }
  return []
}

async function request<T>(path: string, init?: RequestInit): Promise<{ data: T; response: Response }> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body?.error ?? 'http_error',
      body?.detail ?? `The server answered with HTTP ${response.status}.`,
      body?.fields ?? {},
    )
  }
  return { data: body as T, response }
}

function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = []
  let current = ''
  let quoted = false
  for (const char of text) {
    if (char === '"') quoted = !quoted
    if (char === separator && !quoted) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts
}

/** Parses `Server-Timing: routing;dur=3800;desc="3 routes, ...", weather;dur=600`. */
export function parseServerTiming(header: string | null): StageTiming[] {
  if (!header) return []
  return splitOutsideQuotes(header, ',')
    .map((entry) => splitOutsideQuotes(entry, ';').map((part) => part.trim()))
    .filter((parts) => parts[0])
    .map(([name, ...params]) => {
      const values: Record<string, string> = {}
      for (const param of params) {
        const eq = param.indexOf('=')
        if (eq === -1) continue
        values[param.slice(0, eq).trim()] = param.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
      }
      return { name, ms: Number(values.dur ?? 0), description: values.desc ?? '' }
    })
}

export async function createPlan(input: PlanInput): Promise<{ plan: Plan; timings: StageTiming[] }> {
  const { data, response } = await request<Plan>('/api/plans', { method: 'POST', body: JSON.stringify(input) })
  return { plan: data, timings: parseServerTiming(response.headers.get('Server-Timing')) }
}

export async function getPlan(id: string): Promise<Plan> {
  return (await request<Plan>(`/api/plans/${encodeURIComponent(id)}`)).data
}

export async function getHeatmap(id: string): Promise<Heatmap> {
  return (await request<Heatmap>(`/api/plans/${encodeURIComponent(id)}/heatmap`)).data
}

export async function geocode(query: string, signal?: AbortSignal): Promise<Place[]> {
  const { data } = await request<{ results: Place[] }>(`/api/geocode?q=${encodeURIComponent(query)}`, { signal })
  return data.results
}

export async function getTimezone(lat: number, lon: number): Promise<TimezoneInfo> {
  return (await request<TimezoneInfo>(`/api/timezone?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`)).data
}
