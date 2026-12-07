import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChartColumn, Check } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, createPlan, getHeatmap, getPlan, type PlanProgress } from '@/api/client'
import type { PlanInput, StageTiming } from '@/api/types'
import { RecentTripsList, RecentTripsMenu } from '@/components/RecentTrips'
import { ResultsPanel } from '@/components/ResultsPanel'
import { ThemeToggle } from '@/components/ThemeToggle'
import { TripForm } from '@/components/TripForm'
import { TripSummary } from '@/components/TripSummary'
import { useRecent } from '@/lib/recent'
import { useSearchParam } from '@/lib/url'
import { useUi } from '@/state/store'

// The map (MapLibre is the largest dependency, plus its legend and time slider) and the
// Insights page load in their own chunks, so the form shows first.
const MapView = lazy(() => import('@/components/map/MapView'))
const InsightsPage = lazy(() => import('@/components/insights/InsightsPage'))

export default function App() {
  // The open plan (?plan=<id>) and page (?view=insights) live in the URL: shareable, and
  // the browser's back button works.
  const [planId, setPlanId] = useSearchParam('plan')
  const [view, setView] = useSearchParam('view')
  if (view === 'insights') {
    return (
      <Suspense fallback={<PageLoading />}>
        <InsightsPage onBack={() => setView(null)} />
      </Suspense>
    )
  }
  return <Planner planId={planId} setPlanId={setPlanId} openInsights={() => setView('insights')} />
}

interface PlannerProps {
  planId: string | null
  setPlanId: (id: string | null) => void
  openInsights: () => void
}

function Planner({ planId, setPlanId, openInsights }: PlannerProps) {
  const queryClient = useQueryClient()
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

  const [progress, setProgress] = useState<PlanProgress[]>([])
  const create = useMutation({
    // The server streams each stage as it starts; the notice shows them as they arrive.
    mutationFn: (input: PlanInput) => {
      setProgress([])
      return createPlan(input, (step) =>
        setProgress((steps) => [...steps.filter((s) => !(s.stage === 'routing' && step.stage === 'routes')), step]),
      )
    },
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
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, height: '100dvh' }}>
      <Box
        component="aside"
        sx={{
          order: { xs: 2, md: 1 },
          flex: { xs: 1, md: 'none' },
          width: { md: 360, lg: 420 },
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          bgcolor: 'concrete',
          borderRight: { md: 1 },
          borderColor: { md: 'divider' },
        }}
      >
        <Box component="header" sx={{ px: 2.5, pt: 2, pb: 2, borderBottom: 1, borderColor: 'divider' }}>
          <Stack direction="row" sx={{ alignItems: 'center', '& .MuiIconButton-root': { p: 0.75 } }}>
            <Typography variant="h1" sx={{ mr: 'auto', fontSize: { xs: '1.0625rem', sm: '1.125rem' } }}>
              Weather-aware truck routing
            </Typography>
            <Tooltip title="Insights">
              <IconButton aria-label="Insights" onClick={openInsights}>
                <ChartColumn size={20} />
              </IconButton>
            </Tooltip>
            <RecentTripsMenu currentId={plan?.id ?? null} onOpen={openPlan} />
            <ThemeToggle />
          </Stack>
          {/* Explains the app on the empty form; once a plan is open the space goes to results. */}
          {!plan && (
            <Typography variant="body2" sx={{ mt: 0.5, color: 'text.secondary' }}>
              Compares three truck routes by the forecast each stretch will have when the truck gets there.
            </Typography>
          )}
        </Box>
        <Stack ref={sidebar} spacing={4} sx={{ flex: 1, overflowY: 'auto', px: 2.5, py: 2.5 }}>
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
          {create.isPending && <PlanningNotice steps={progress} />}
          {error && !create.isPending && <ErrorNotice error={error} />}
          {plan && !create.isPending && <ResultsPanel plan={plan} timings={timings} onReplan={(departureLocal) => create.mutate({ ...plan.request, departure_local: departureLocal })} />}
          {!plan && !planId && !create.isPending && <RecentTripsList onOpen={openPlan} />}
        </Stack>
      </Box>

      <Box
        component="main"
        sx={{ position: 'relative', order: { xs: 1, md: 2 }, height: { xs: '58dvh', md: 'auto' }, flexShrink: 0, flex: { md: 1 } }}
      >
        <Suspense fallback={<Box sx={{ width: 1, height: 1, bgcolor: 'muted' }} aria-label="Loading map" />}>
          <MapView plan={plan} heatmap={heatmapQuery.data ?? null} heatmapLoading={heatmapQuery.isFetching} />
        </Suspense>
      </Box>
    </Box>
  )
}

/** What the server is doing right now, from its streamed stages: done ones ticked, the
 * current one spinning. Before the first stage arrives, a single line says what's coming. */
function PlanningNotice({ steps }: { steps: PlanProgress[] }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const shown = steps.length ? steps : [{ stage: 'start', message: 'Finding truck routes' }]
  return (
    <Paper variant="outlined" role="status" aria-live="polite" sx={{ p: 2 }}>
      <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {shown.map((step, i) => {
          const current = i === shown.length - 1
          return (
            <Stack component="li" key={step.stage} direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
              <Box sx={{ width: 18, height: 20, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                {current ? (
                  <CircularProgress size={15} thickness={5} aria-hidden />
                ) : (
                  <Check size={16} color="var(--mui-palette-risk-low)" aria-hidden />
                )}
              </Box>
              <Typography variant="body2" sx={{ color: current ? 'text.primary' : 'text.secondary' }}>
                {step.message}
              </Typography>
            </Stack>
          )
        })}
      </Stack>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1.25, ml: 3.6 }}>
        Usually 3 to 8 seconds{seconds >= 2 ? `, ${seconds} s so far` : ''}.
      </Typography>
    </Paper>
  )
}

function ErrorNotice({ error }: { error: Error }) {
  const lines = error instanceof ApiError ? error.fieldMessages() : []
  return (
    <Alert severity="error" variant="outlined">
      <AlertTitle sx={{ fontWeight: 600 }}>{error.message}</AlertTitle>
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </Alert>
  )
}

function PageLoading() {
  return (
    <Box sx={{ display: 'grid', placeItems: 'center', height: '100dvh' }}>
      <CircularProgress aria-label="Loading" />
    </Box>
  )
}
