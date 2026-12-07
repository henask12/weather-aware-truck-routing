import type { Briefing, DepartureOption, Health, Heatmap, Place, Plan, PlanInput, RiskRules, StageTiming, Stats, TimezoneInfo } from './types'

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

/** A planning stage as the server starts it, e.g. {stage: "weather", message: "Checking the
 * forecast at 61 checkpoints, …"}. */
export interface PlanProgress {
  stage: string
  message: string
}

type StreamLine =
  | ({ type: 'progress' } & PlanProgress)
  | { type: 'plan'; plan: Plan; server_timing: string }
  | { type: 'error'; status: number; error: string; detail: string }

/** Reads the streamed plan: progress lines as they arrive, then the plan or an error. */
export async function readPlanStream(
  response: Response,
  onProgress: (progress: PlanProgress) => void,
): Promise<{ plan: Plan; timings: StageTiming[] }> {
  let result: { plan: Plan; timings: StageTiming[] } | null = null
  const handle = (text: string) => {
    if (!text.trim()) return
    const line = JSON.parse(text) as StreamLine
    if (line.type === 'progress') onProgress({ stage: line.stage, message: line.message })
    else if (line.type === 'error') throw new ApiError(line.status, line.error, line.detail)
    else result = { plan: line.plan, timings: parseServerTiming(line.server_timing) }
  }
  const reader = response.body?.getReader()
  if (reader) {
    const decoder = new TextDecoder()
    let buffered = ''
    for (;;) {
      const { done, value } = await reader.read()
      buffered += decoder.decode(value, { stream: !done })
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      lines.forEach(handle)
      if (done) break
    }
    handle(buffered)
  } else {
    ;(await response.text()).split('\n').forEach(handle)
  }
  if (!result) throw new ApiError(0, 'incomplete', 'The connection closed before the plan arrived. Try again.')
  return result
}

/** Plans a trip. With `onProgress`, the server streams each stage as it starts. */
export async function createPlan(
  input: PlanInput,
  onProgress?: (progress: PlanProgress) => void,
): Promise<{ plan: Plan; timings: StageTiming[] }> {
  if (!onProgress) {
    const { data, response } = await request<Plan>('/api/plans', { method: 'POST', body: JSON.stringify(input) })
    return { plan: data, timings: parseServerTiming(response.headers.get('Server-Timing')) }
  }
  let response: Response
  try {
    response = await fetch('/api/plans', {
      method: 'POST',
      body: JSON.stringify(input),
      headers: { Accept: 'application/x-ndjson, application/json;q=0.9', 'Content-Type': 'application/json' },
    })
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  if (!response.ok) {
    // Rejected before planning started (a field error, a throttle): one JSON body.
    const body = await response.json().catch(() => null)
    throw new ApiError(
      response.status,
      body?.error ?? 'http_error',
      body?.detail ?? `The server answered with HTTP ${response.status}.`,
      body?.fields ?? {},
    )
  }
  return readPlanStream(response, onProgress)
}

export async function getPlan(id: string): Promise<Plan> {
  return (await request<Plan>(`/api/plans/${encodeURIComponent(id)}`)).data
}

/** The best route for each departure hour over the next day (loads after the plan). */
export async function getDepartures(id: string): Promise<DepartureOption[]> {
  return (await request<{ options: DepartureOption[] }>(`/api/plans/${encodeURIComponent(id)}/departures`)).data.options
}

export interface AskTurn {
  question: string
  answer: string
}

/** A follow-up question about a plan, answered by the AI from the plan's facts. */
export async function askAboutPlan(id: string, question: string, history: AskTurn[]): Promise<{ answer: string; model: string }> {
  return (
    await request<{ answer: string; model: string }>(`/api/plans/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question, history }),
    })
  ).data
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

export async function getRules(): Promise<RiskRules> {
  return (await request<RiskRules>('/api/rules')).data
}

export async function getHealth(): Promise<Health> {
  return (await request<Health>('/api/health')).data
}

export async function getStats(): Promise<Stats> {
  return (await request<Stats>('/api/stats')).data
}

/** Writes the plan's AI briefing (or returns the one already written). */
export async function createBriefing(planId: string): Promise<Briefing> {
  return (await request<Briefing>(`/api/plans/${encodeURIComponent(planId)}/briefing`, { method: 'POST' })).data
}
