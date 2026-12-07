import { create } from 'zustand'
import type { Plan, RiskKey } from '@/api/types'

// Trips planned or opened in this browser, newest first, to reopen in one click. Kept in
// localStorage (only this browser sees them); plans themselves stay on the server.

export interface RecentTrip {
  id: string
  origin: string
  destination: string
  departure: number // unix seconds
  timezone: string
  loadLb: number
  recommended: string // route id
  worst: RiskKey | null // worst level on the recommended route
}

const STORAGE_KEY = 'spotter-recent-trips'
export const MAX_RECENT = 8

function load(): RecentTrip[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? (parsed as RecentTrip[]).filter((t) => t && typeof t.id === 'string') : []
  } catch {
    return []
  }
}

function save(trips: RecentTrip[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trips))
  } catch {
    // storage blocked: the list still works for this visit
  }
}

export function tripOf(plan: Plan): RecentTrip {
  const best = plan.routes.find((r) => r.id === plan.recommended_route_id)
  return {
    id: plan.id,
    origin: plan.request.origin.label,
    destination: plan.request.destination.label,
    departure: plan.departure,
    timezone: plan.request.timezone,
    loadLb: plan.request.load_lb,
    recommended: plan.recommended_route_id,
    worst: best?.worst_level ?? null,
  }
}

/** The list with `trip` moved (or added) to the front, capped. */
export function withTrip(trips: RecentTrip[], trip: RecentTrip): RecentTrip[] {
  return [trip, ...trips.filter((t) => t.id !== trip.id)].slice(0, MAX_RECENT)
}

interface RecentState {
  trips: RecentTrip[]
  remember: (plan: Plan) => void
  clear: () => void
}

export const useRecent = create<RecentState>((set, get) => ({
  trips: typeof window === 'undefined' ? [] : load(),
  remember: (plan) => {
    const trips = withTrip(get().trips, tripOf(plan))
    save(trips)
    set({ trips })
  },
  clear: () => {
    save([])
    set({ trips: [] })
  },
}))
