import { create } from 'zustand'
import type { HeatLayer } from '@/lib/heatmap'

// UI state shared by the panel and the map. The slider position lives here (not in React
// component state) so only the few subscribers that need it re-render while scrubbing.

export const MAX_HOURS = 48

interface UiState {
  selectedRouteId: string | null
  hoveredRouteId: string | null
  focusedCheckpoint: { routeId: string; index: number } | null
  hours: number // slider position: hours after departure
  playing: boolean
  heatLayer: HeatLayer | 'off'
  selectRoute: (id: string | null) => void
  hoverRoute: (id: string | null) => void
  focusCheckpoint: (value: { routeId: string; index: number } | null) => void
  setHours: (hours: number) => void
  setPlaying: (playing: boolean) => void
  setHeatLayer: (layer: HeatLayer | 'off') => void
  reset: (selectedRouteId: string | null) => void
}

export const useUi = create<UiState>((set) => ({
  selectedRouteId: null,
  hoveredRouteId: null,
  focusedCheckpoint: null,
  hours: 0,
  playing: false,
  heatLayer: 'risk',
  selectRoute: (id) => set({ selectedRouteId: id }),
  hoverRoute: (id) => set({ hoveredRouteId: id }),
  focusCheckpoint: (value) => set({ focusedCheckpoint: value }),
  setHours: (hours) => set({ hours: Math.min(Math.max(hours, 0), MAX_HOURS) }),
  setPlaying: (playing) => set({ playing }),
  setHeatLayer: (heatLayer) => set({ heatLayer }),
  reset: (selectedRouteId) =>
    set({ selectedRouteId, hoveredRouteId: null, focusedCheckpoint: null, hours: 0, playing: false }),
}))
