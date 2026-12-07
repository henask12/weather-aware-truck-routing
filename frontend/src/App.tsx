import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, LoaderCircle } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, createPlan, getHeatmap, getPlan } from '@/api/client'
import type { StageTiming } from '@/api/types'
import { MapLegend } from '@/components/map/MapLegend'
import { TimeSlider } from '@/components/map/TimeSlider'
import { RecentTripsList, RecentTripsMenu } from '@/components/RecentTrips'
import { ResultsPanel } from '@/components/ResultsPanel'
import { ThemeToggle } from '@/components/ThemeToggle'
import { TripForm } from '@/components/TripForm'
import { TripSummary } from '@/components/TripSummary'
import { useRecent } from '@/lib/recent'
import { useUi } from '@/state/store'

// The map (MapLibre is the largest dependency) loads in its own chunk, so the form shows first.
const MapView = lazy(() => import('@/components/map/MapView'))

/** The open plan lives in the URL (?plan=<id>), so a plan can be shared and survives reloads. */
function usePlanId(): [string | null, (id: string | null) => void] {
  const read = () => new URLSearchParams(window.location.search).get('plan')
  const [planId, setPlanId] = useState(read)
  useEffect(() => {
    const onPopState = () => setPlanId(read())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
  const update = useCallback((next: string | null) => {
    const url = new URL(window.location.href)
    if (next) url.searchParams.set('plan', next)
    else url.searchParams.delete('plan')
    window.history.pushState(null, '', url)
    setPlanId(next)
  }, [])
  return [planId, update]
}

export default function App() {
  const queryClient = useQueryClient()
  const [planId, setPlanId] = usePlanId()
  const [fresh, setFresh] = useState<{ planId: string; timings: StageTiming[] } | null>(null)
  // With a plan open, the form folds into a one-line summary so the results start near the top.
  const [editing, setEditing] = useState(false)
  const reset = useUi((s) => s.reset)

  const planQuery = useQuery({
    queryKey: ['plan', planId],
    queryFn: () => getPlan(planId as string),
    enabled: Boolean(planId),
    staleTime: Infinity,
    retry: false,
  })
  const plan = planQuery.data ?? null

  const heatmapQuery = useQuery({
    queryKey: ['heatmap', planId],
    queryFn: () => getHeatmap(planId as string),
    enabled: Boolean(plan),
    staleTime: Infinity,
    retry: 1,
  })

  const create = useMutation({
    mutationFn: createPlan,
    onSuccess: ({ plan: created, timings }) => {
      queryClient.setQueryData(['plan', created.id], created)
      setFresh({ planId: created.id, timings })
      setPlanId(created.id)
      setEditing(false)
    },
  })

  // A new plan (created here or opened from a link) starts on its recommended route at hour 0,
  // with the sidebar back at the top where the recommendation is.
  // It is also remembered in this browser's recent trips.
  const sidebar = useRef<HTMLDivElement>(null)
  const remember = useRecent((s) => s.remember)
  useEffect(() => {
    if (!plan) return
    reset(plan.recommended_route_id)
    remember(plan)
    sidebar.current?.scrollTo({ top: 0 })
  }, [plan, reset, remember])

  const openPlan = useCallback(
    (id: string) => {
      setEditing(false)
      setPlanId(id)
    },
    [setPlanId],
  )
  const startNewTrip = useCallback(() => {
    create.reset()
    setEditing(false)
    setPlanId(null)
    sidebar.current?.scrollTo({ top: 0 })
  }, [create, setPlanId])

  const timings = fresh && plan && fresh.planId === plan.id ? fresh.timings : null
  const error = create.error ?? planQuery.error

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <aside className="order-2 flex min-h-0 flex-1 flex-col border-border bg-concrete md:order-1 md:w-[360px] md:flex-none lg:w-[420px] md:border-r">
        <header className="border-b border-border px-5 pt-4 pb-4">
          <div className="flex items-center gap-1">
            <h1 className="mr-auto text-xl font-bold md:text-lg lg:text-xl">Weather-aware truck routing</h1>
            <RecentTripsMenu currentId={plan?.id ?? null} onOpen={openPlan} />
            <ThemeToggle />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Compares three truck routes by the forecast each stretch will have when the truck gets there.
          </p>
        </header>
        <div ref={sidebar} className="flex-1 space-y-8 overflow-y-auto px-5 py-5">
          {plan && !editing && !create.isPending ? (
            <TripSummary trip={plan.request} onEdit={() => setEditing(true)} onNew={startNewTrip} />
          ) : (
            <TripForm
              key={plan?.id ?? 'new'}
              initial={plan?.request ?? null}
              pending={create.isPending}
              onSubmit={(input) => create.mutate(input)}
              onCancel={plan ? () => setEditing(false) : undefined}
            />
          )}
          {create.isPending && <PlanningNotice />}
          {error && !create.isPending && <ErrorNotice error={error} />}
          {plan && !create.isPending && <ResultsPanel plan={plan} timings={timings} />}
          {!plan && !planId && !create.isPending && <RecentTripsList onOpen={openPlan} />}
        </div>
      </aside>

      <main className="relative order-1 h-[58dvh] shrink-0 md:order-2 md:h-auto md:flex-1">
        <Suspense fallback={<div className="size-full bg-muted" aria-label="Loading map" />}>
          <MapView plan={plan} heatmap={heatmapQuery.data ?? null} />
        </Suspense>
        {plan && (
          <div className="absolute top-3 right-3 flex flex-col items-end">
            <MapLegend hasHeatmap={Boolean(heatmapQuery.data)} />
            {heatmapQuery.isFetching && (
              <p className="mt-2 flex items-center gap-2 rounded-md bg-background/95 px-3 py-2 text-xs shadow">
                <LoaderCircle className="size-3.5 animate-spin" /> Loading the 48-hour weather shading…
              </p>
            )}
          </div>
        )}
        {plan && (
          <div className="absolute inset-x-2 bottom-7 sm:inset-x-3 md:right-14 md:left-auto md:w-[min(560px,calc(100%-7rem))]">
            <TimeSlider plan={plan} />
          </div>
        )}
      </main>
    </div>
  )
}

function PlanningNotice() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <div className="flex gap-3 rounded-md border border-border bg-background p-4 text-sm" role="status">
      <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
      <p>
        Finding truck routes and checking the forecast at every checkpoint for the time the truck gets there.
        This usually takes 3 to 8 seconds{seconds >= 2 ? ` (${seconds} s so far)` : ''}.
      </p>
    </div>
  )
}

function ErrorNotice({ error }: { error: Error }) {
  const lines = error instanceof ApiError ? error.fieldMessages() : []
  return (
    <div role="alert" className="flex gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="space-y-1">
        <p className="font-semibold">{error.message}</p>
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  )
}
