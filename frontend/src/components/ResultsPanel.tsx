import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { Check, Link2, MapPin, Star } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { lazy, memo, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { getDepartures, getHealth } from '@/api/client'
import type { Checkpoint, DepartureOption, Plan, PlanRoute, RiskKey, StageTiming } from '@/api/types'
import { LevelTag } from '@/components/LevelTag'
import { RoadShields } from '@/components/RoadShield'
import { inkOn } from '@/lib/chart'
import { betterDeparture, riskSummary } from '@/lib/departures'
import { formatDuration, formatMiles } from '@/lib/format'
import { avoidedHazard, hazards, unforecast } from '@/lib/hazards'
import { driveBreakdown, stopsSummary } from '@/lib/stops'
import { RISK_LEVELS, riskColor, riskLabel, riskVar } from '@/lib/risk'
import { useResolvedTheme } from '@/lib/theme'
import { formatDateTime, formatEta, localInputValue } from '@/lib/time'
import { useUi } from '@/state/store'
import { tint } from '@/theme'

// The AI card loads on demand, in its own chunk.
const BriefingCard = lazy(() => import('@/components/BriefingCard').then((m) => ({ default: m.BriefingCard })))

interface ResultsPanelProps {
  plan: Plan
  timings: StageTiming[] | null
  onReplan: (departureLocal: string) => void // plan the same trip with another departure
}

const PRIMARY = 'var(--mui-palette-primary-main)'

export function ResultsPanel({ plan, timings, onReplan }: ResultsPanelProps) {
  const selectedId = useUi((s) => s.selectedRouteId) ?? plan.recommended_route_id
  const routes = [...plan.routes].sort((a, b) => a.rank - b.rank)
  const recommended = plan.routes.find((r) => r.id === plan.recommended_route_id) ?? routes[0]
  const selected = plan.routes.find((r) => r.id === selectedId) ?? recommended

  return (
    <Stack spacing={3}>
      <Recommendation plan={plan} route={recommended} />
      <DepartureOptions plan={plan} onReplan={onReplan} />

      <Box component="section" aria-labelledby="routes-heading">
        <Typography id="routes-heading" variant="h3" component="h2" sx={{ color: 'text.secondary', mb: 1 }}>
          {plan.routes.length === 1 ? 'Route' : `${plan.routes.length} routes, best first`}
        </Typography>
        <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
          <List component="div" disablePadding>
            {routes.map((route, i) => (
              <RouteRow
                key={route.id}
                route={route}
                timeZone={plan.request.timezone}
                selected={route.id === selected.id}
                divider={i < routes.length - 1}
              />
            ))}
          </List>
        </Paper>
      </Box>

      <DetailTabs plan={plan} route={selected} />
      <PlanFooter plan={plan} timings={timings} />
    </Stack>
  )
}

function Recommendation({ plan, route }: { plan: Plan; route: PlanRoute }) {
  const tz = plan.request.timezone
  return (
    <Stack component="section" aria-labelledby="recommendation-heading" spacing={1.5}>
      {plan.no_safe_route && (
        <Alert
          severity="error"
          variant="outlined"
          sx={{
            borderColor: tint(riskVar('no_travel'), 45),
            bgcolor: tint(riskVar('no_travel'), 10),
            color: 'text.primary',
            '& .MuiAlert-icon': { color: riskVar('no_travel') },
          }}
        >
          Every route crosses No Travel conditions in this window. Route {route.id} has the least; a later departure may
          be safer.
        </Alert>
      )}
      <Box>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Leaving {formatDateTime(plan.departure, tz)} with {plan.request.load_lb.toLocaleString('en-US')} lb
        </Typography>
        <Typography
          id="recommendation-heading"
          variant="h2"
          sx={{ mt: 0.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5 }}
        >
          <span>Take route {route.id}</span>
          <RoadShields names={route.road_names} />
        </Typography>
        <Typography variant="body2" sx={{ mt: 0.5 }}>
          {formatMiles(route.distance_mi)} in {formatDuration(route.duration_s)}, arriving {formatEta(route.arrival, tz)}
        </Typography>
        {driveBreakdown(route) && (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
            {driveBreakdown(route)} (driver hours rules), so the truck meets each stretch's weather later
          </Typography>
        )}
        {plan.routes.length > 1 && (
          <Typography variant="body2" sx={{ mt: 1, color: 'text.secondary' }}>
            {route.reason}
          </Typography>
        )}
      </Box>
      <AvoidedCallout plan={plan} route={route} />
      {plan.warnings.map((warning) => (
        <Alert key={warning} severity="info" icon={false} sx={{ bgcolor: 'muted', color: 'text.primary' }}>
          {warning}
        </Alert>
      ))}
    </Stack>
  )
}

/** Why the pick isn't the fastest route: the hazard it avoids, and what that costs in time.
 * This is the app's main point, so it gets its own line rather than the grey reason text. */
function AvoidedCallout({ plan, route }: { plan: Plan; route: PlanRoute }) {
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  const setHours = useUi((s) => s.setHours)
  const setPlaying = useUi((s) => s.setPlaying)
  const found = avoidedHazard(plan)
  if (!found) return null
  const { fastest, hazard, extraS } = found
  const tz = plan.request.timezone
  const single = hazard.from.index === hazard.to.index
  const where = single
    ? `mile ${Math.round(hazard.from.mile)} at ${formatEta(hazard.from.eta, tz)}`
    : `miles ${Math.round(hazard.from.mile)} to ${Math.round(hazard.to.mile)}, ${formatEta(hazard.from.eta, tz)} to ${formatEta(hazard.to.eta, tz)}`
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 1.5,
        pl: 2,
        position: 'relative',
        overflow: 'hidden',
        bgcolor: tint(riskVar(hazard.level), 7),
        borderColor: tint(riskVar(hazard.level), 40),
        '&::before': { content: '""', position: 'absolute', inset: '0 auto 0 0', width: 4, bgcolor: riskVar(hazard.level) },
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        Route {fastest.id} is {formatDuration(extraS)} faster but has {riskLabel(hazard.level)} weather
      </Typography>
      <Typography variant="body2" sx={{ mt: 0.25 }}>
        {where}: {hazard.worst.reason}. Route {route.id} avoids it.
      </Typography>
      <Button
        size="small"
        startIcon={<MapPin size={15} />}
        onClick={() => {
          setPlaying(false)
          setHours(Math.round(((hazard.worst.eta - plan.departure) / 3600) * 4) / 4)
          focusCheckpoint({ routeId: fastest.id, index: hazard.worst.index })
        }}
        sx={{ mt: 0.5, ml: -0.75 }}
      >
        Show it on the map
      </Button>
    </Paper>
  )
}

const STRIP_LABELS: Record<number, string> = { 0: 'Now', 6: '+6h', 12: '+12h', 18: '+18h', 24: '+24h' }

/** The next 24 hours of departures: each cell is the best route if the truck left then,
 * coloured by its worst level. A clearly safer departure is spelled out above the strip. */
function DepartureOptions({ plan, onReplan }: { plan: Plan; onReplan: (departureLocal: string) => void }) {
  const theme = useResolvedTheme()
  // Loads after the plan: it needs a day more of forecast, which is slow to fetch.
  const query = useQuery({
    queryKey: ['departures', plan.id],
    queryFn: () => getDepartures(plan.id),
    staleTime: Infinity,
    retry: 1,
  })
  if (query.isError) return null
  if (!query.data) {
    return (
      <Box component="section" aria-labelledby="departures-heading" aria-busy>
        <Typography id="departures-heading" variant="h3" component="h2" sx={{ color: 'text.secondary', mb: 1 }}>
          If you leave later
        </Typography>
        <Skeleton variant="rounded" height={26} />
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.75 }}>
          Checking the next 24 hours of departures…
        </Typography>
      </Box>
    )
  }
  const options = query.data
  if (options.length < 2) return null
  const tz = plan.request.timezone
  const now = options[0]
  const better = betterDeparture(options)
  const replan = (option: DepartureOption) => onReplan(localInputValue(new Date(option.departure * 1000), tz))
  const last = options.length - 1

  return (
    <Box component="section" aria-labelledby="departures-heading">
      <Typography id="departures-heading" variant="h3" component="h2" sx={{ color: 'text.secondary', mb: 1 }}>
        If you leave later
      </Typography>
      {better ? (
        <Paper variant="outlined" sx={{ p: 1.5, mb: 1.25 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            Leave {formatEta(better.departure, tz)} ({better.offset_h} h later): {riskSummary(better)}
          </Typography>
          <Typography variant="body2" sx={{ mt: 0.25, color: 'text.secondary' }}>
            Route {better.route_id}, arriving {formatEta(better.arrival, tz)}, instead of {riskSummary(now).toLowerCase()}{' '}
            now.
          </Typography>
          <Button size="small" variant="contained" onClick={() => replan(better)} sx={{ mt: 1 }}>
            Plan this departure
          </Button>
        </Paper>
      ) : (
        <Typography variant="body2" sx={{ mb: 1 }}>
          {now.worst_level === 'low' || now.worst_level === null
            ? 'Leaving as planned is fine; no hour in the next day is safer.'
            : 'No departure in the next day is safer than leaving as planned.'}
        </Typography>
      )}
      <Box
        role="group"
        aria-label="Best route for each departure hour; select one to plan it"
        sx={{ display: 'flex', gap: '2px' }}
      >
        {options.map((option) => {
          const fill = riskColor(option.worst_level, theme)
          const label = `Leave ${formatEta(option.departure, tz)}: route ${option.route_id}, ${riskSummary(option)}, arrives ${formatEta(option.arrival, tz)}`
          return (
            <Tooltip key={option.offset_h} title={label} placement="top" disableInteractive>
              <ButtonBase
                aria-label={label}
                onClick={() => option.offset_h > 0 && replan(option)}
                disabled={option.offset_h === 0}
                sx={{
                  flex: 1,
                  height: 26,
                  borderRadius: '3px',
                  fontSize: 10,
                  fontWeight: 700,
                  outlineOffset: 1,
                  ...(option.offset_h === 0 && { outline: '2px solid', outlineColor: 'text.primary' }),
                  ...(better?.offset_h === option.offset_h && { outline: '2px solid', outlineColor: 'primary.main' }),
                  '&:hover': { filter: 'brightness(0.92)' },
                }}
                style={{ background: fill, color: inkOn(fill) }}
              >
                {option.route_id}
              </ButtonBase>
            </Tooltip>
          )
        })}
      </Box>
      <Box aria-hidden sx={{ display: 'flex', mt: 0.5 }}>
        {options.map((option) => (
          <Box
            key={option.offset_h}
            sx={{ flex: 1, fontSize: 10, color: 'text.secondary', textAlign: option.offset_h === last ? 'right' : 'left', whiteSpace: 'nowrap' }}
          >
            {STRIP_LABELS[option.offset_h] ?? ''}
          </Box>
        ))}
      </Box>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
        Each box is the best route if you leave that hour (same forecasts, same drive times). Select one to plan it.
      </Typography>
    </Box>
  )
}

interface RouteRowProps {
  route: PlanRoute
  timeZone: string
  selected: boolean
  divider: boolean
}

function RouteRow({ route, timeZone, selected, divider }: RouteRowProps) {
  const selectRoute = useUi((s) => s.selectRoute)
  const hoverRoute = useUi((s) => s.hoverRoute)
  const hazards = RISK_LEVELS.filter((level) => level !== 'low' && route.miles_by_level[level] > 0)
  return (
    <ListItemButton
      selected={selected}
      divider={divider}
      aria-pressed={selected}
      onClick={() => selectRoute(route.id)}
      onMouseEnter={() => hoverRoute(route.id)}
      onMouseLeave={() => hoverRoute(null)}
      onFocus={() => hoverRoute(route.id)}
      onBlur={() => hoverRoute(null)}
      sx={{
        display: 'block',
        px: 2,
        py: 1.5,
        // The recommended route keeps a faint tint even when another is selected.
        ...(route.recommended && !selected && { bgcolor: tint(PRIMARY, 4) }),
        '&.Mui-selected': { bgcolor: tint(PRIMARY, 11) },
        '&.Mui-selected:hover': { bgcolor: tint(PRIMARY, 15) },
        '&.Mui-selected::before': {
          content: '""',
          position: 'absolute',
          inset: '0 auto 0 0',
          width: 4,
          bgcolor: 'primary.main',
        },
      }}
    >
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            width: 28,
            height: 28,
            flexShrink: 0,
            borderRadius: '50%',
            typography: 'body2',
            fontWeight: 700,
            ...(route.recommended
              ? { bgcolor: 'primary.main', color: 'primary.contrastText' }
              : { bgcolor: 'muted', color: 'text.primary' }),
          }}
        >
          {route.id}
        </Box>
        <Stack spacing={0.5} sx={{ minWidth: 0, alignItems: 'flex-start' }}>
          {route.recommended && (
            <Chip
              size="small"
              color="primary"
              icon={<Star size={12} fill="currentColor" aria-hidden />}
              label="Recommended"
              sx={{ height: 20, fontSize: 11, '& .MuiChip-label': { px: 0.75 } }}
            />
          )}
          <RoadShields names={route.road_names} />
        </Stack>
        <Box sx={{ ml: 'auto', textAlign: 'right', typography: 'body2', lineHeight: 1.3 }}>
          <Box sx={{ fontWeight: 600 }}>{formatDuration(route.duration_s)}</Box>
          <Box sx={{ color: 'text.secondary' }}>{formatMiles(route.distance_mi)}</Box>
          {stopsSummary(route) && <Box sx={{ color: 'text.secondary', typography: 'caption' }}>{stopsSummary(route)}</Box>}
        </Box>
      </Stack>
      <RiskStrip route={route} />
      <Typography variant="caption" component="p" sx={{ mt: 0.75, color: 'text.secondary' }}>
        {hazards.length === 0
          ? 'Low risk the whole way'
          : hazards.map((level) => `${formatMiles(route.miles_by_level[level])} ${riskLabel(level)}`).join(', ')}
        {route.miles_by_level.unknown > 0 && `, ${formatMiles(route.miles_by_level.unknown)} without forecast`}
        <Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
          . Arrives {formatEta(route.arrival, timeZone)}.
        </Box>
      </Typography>
      {!route.recommended && (
        <Typography variant="caption" component="p" sx={{ mt: 0.5 }}>
          {route.reason}
        </Typography>
      )}
    </ListItemButton>
  )
}

/** Consecutive checkpoints at the same level, merged: one block per stretch of the strip. */
function runs(route: PlanRoute): { level: RiskKey | null; miles: number; start: number }[] {
  const out: { level: RiskKey | null; miles: number; start: number }[] = []
  for (const cp of route.checkpoints) {
    const last = out.at(-1)
    if (last && last.level === cp.level) last.miles += cp.covered_mi
    else out.push({ level: cp.level, miles: cp.covered_mi, start: cp.index })
  }
  return out
}

/** The route as a strip from start to destination, coloured by each checkpoint's stretch. */
function RiskStrip({ route }: { route: PlanRoute }) {
  return (
    <Box
      role="img"
      aria-label={`Risk along route ${route.id}, start to destination`}
      sx={{ display: 'flex', mt: 1.5, height: 10, width: '100%', overflow: 'hidden', borderRadius: 5, bgcolor: 'muted' }}
    >
      {runs(route).map((run) => (
        <span key={run.start} style={{ width: `${(run.miles / route.distance_mi) * 100}%`, background: riskVar(run.level) }} />
      ))}
    </Box>
  )
}

function conditions(cp: Checkpoint): string {
  if (cp.wind_mph === null) return 'No forecast for this time and place'
  const parts = [`Wind ${Math.round(cp.wind_mph)} mph`]
  if (cp.gust_mph !== null && cp.gust_mph >= cp.wind_mph + 5) parts[0] += ` (gusts ${Math.round(cp.gust_mph)})`
  if ((cp.rain_in_hr ?? 0) > 0) parts.push(`rain ${cp.rain_in_hr} in/hr`)
  if ((cp.snow_in_hr ?? 0) > 0) parts.push(`snow ${cp.snow_in_hr} in/hr`)
  if (parts.length === 1) parts.push('dry')
  return parts.join(', ')
}

/** Where the weather matters on the selected route, in driving order. Click one to see it on the map. */
function HazardList({ route, plan }: { route: PlanRoute; plan: Plan }) {
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  const found = hazards(route)
  const gaps = unforecast(route)
  const tz = plan.request.timezone
  return (
    <Box>
      {found.length > 0 && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
          Route {route.id}, in driving order. Select one to see it on the map.
        </Typography>
      )}
      {found.length === 0 ? (
        <Paper variant="outlined" sx={{ px: 2, py: 1.5, display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: riskVar('low'), flexShrink: 0 }} />
          <Typography variant="body2">
            None. Every checkpoint is Low when the truck gets there
            {gaps > 0 ? `, apart from ${gaps} without a forecast` : ''}.
          </Typography>
        </Paper>
      ) : (
        <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
          <List component="div" disablePadding>
            {found.map((hazard, i) => {
              const single = hazard.from.index === hazard.to.index
              return (
                <ListItemButton
                  key={hazard.from.index}
                  divider={i < found.length - 1}
                  onClick={() => focusCheckpoint({ routeId: route.id, index: hazard.worst.index })}
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: '4px 1fr auto',
                    columnGap: 1.5,
                    alignItems: 'start',
                    px: 1.5,
                    py: 1.25,
                  }}
                >
                  <Box aria-hidden sx={{ alignSelf: 'stretch', borderRadius: 2, bgcolor: riskVar(hazard.level) }} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {single
                        ? `Mile ${Math.round(hazard.from.mile)}`
                        : `Miles ${Math.round(hazard.from.mile)} to ${Math.round(hazard.to.mile)}`}
                    </Typography>
                    <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
                      {single
                        ? formatEta(hazard.from.eta, tz)
                        : `${formatEta(hazard.from.eta, tz)} to ${formatEta(hazard.to.eta, tz)}`}
                    </Typography>
                    <Typography variant="caption" component="p" sx={{ mt: 0.25 }}>
                      {hazard.worst.reason}
                    </Typography>
                  </Box>
                  <LevelTag level={hazard.level} />
                </ListItemButton>
              )
            })}
          </List>
        </Paper>
      )}
    </Box>
  )
}

/** Every checkpoint of the selected route, in its own scroll box. */
function CheckpointList({ route, plan }: { route: PlanRoute; plan: Plan }) {
  const focused = useUi((s) => s.focusedCheckpoint)
  const focusedIndex = focused?.routeId === route.id ? focused.index : null
  return (
    <Box>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
        Route {route.id}, every {plan.request.interval_mi} miles, with the weather at the truck's arrival time.
      </Typography>
      {/* Its own scroll box, so a long list doesn't push the rest of the sidebar away. */}
      <Paper
        variant="outlined"
        tabIndex={0}
        aria-label={`All ${route.checkpoints.length} checkpoints on route ${route.id}`}
        sx={{ maxHeight: 360, overflowY: 'auto', overscrollBehavior: 'contain' }}
      >
        <CheckpointRows route={route} timeZone={plan.request.timezone} focusedIndex={focusedIndex} />
      </Paper>
    </Box>
  )
}

type DetailTab = 'hazards' | 'checkpoints' | 'ask'

/** The selected route's details, one at a time, so the sidebar stays short: its hazards, every
 * checkpoint, and the AI briefing with questions (when an AI key is set). */
function DetailTabs({ plan, route }: { plan: Plan; route: PlanRoute }) {
  const [tab, setTab] = useState<DetailTab>('hazards')
  // Mounted on first open and kept, so the checkpoint list costs nothing until wanted and a
  // conversation survives switching tabs.
  const [opened, setOpened] = useState<Set<DetailTab>>(() => new Set(['hazards']))
  const health = useQuery({ queryKey: ['health'], queryFn: getHealth, staleTime: Infinity, retry: false })
  const aiOn = Boolean(health.data?.features.briefing)
  const count = hazards(route).length
  const show = (next: DetailTab) => {
    setTab(next)
    setOpened((done) => new Set(done).add(next))
  }
  const panel = (name: DetailTab, content: ReactNode) =>
    opened.has(name) && (
      <Box role="tabpanel" id={`panel-${name}`} aria-labelledby={`tab-${name}`} hidden={tab !== name} sx={{ pt: 1.5 }}>
        {content}
      </Box>
    )
  return (
    <Box component="section" aria-label={`Details for route ${route.id}`}>
      <Tabs
        value={tab}
        onChange={(_, next: DetailTab) => show(next)}
        variant="fullWidth"
        sx={{
          minHeight: 40,
          borderBottom: 1,
          borderColor: 'divider',
          '& .MuiTab-root': { minHeight: 40, py: 1, px: 1, fontSize: 13, fontWeight: 600, textTransform: 'none', whiteSpace: 'nowrap' },
        }}
      >
        <Tab value="hazards" id="tab-hazards" aria-controls="panel-hazards" label={`Hazards (${count})`} />
        <Tab
          value="checkpoints"
          id="tab-checkpoints"
          aria-controls="panel-checkpoints"
          label={`Checkpoints (${route.checkpoints.length})`}
        />
        {aiOn && <Tab value="ask" id="tab-ask" aria-controls="panel-ask" label="Ask AI" />}
      </Tabs>
      {panel('hazards', <HazardList route={route} plan={plan} />)}
      {panel('checkpoints', <CheckpointList route={route} plan={plan} />)}
      {aiOn &&
        panel(
          'ask',
          <Suspense fallback={<Skeleton variant="rounded" height={120} />}>
            <BriefingCard planId={plan.id} />
          </Suspense>,
        )}
    </Box>
  )
}

// A 10-mile plan can list a few hundred checkpoints: re-render them only when the route or
// the focused row changes, not on every hover elsewhere in the panel.
const CheckpointRows = memo(function CheckpointRows({
  route,
  timeZone,
  focusedIndex,
}: {
  route: PlanRoute
  timeZone: string
  focusedIndex: number | null
}) {
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  const list = useRef<HTMLDivElement>(null)
  // A checkpoint picked on the map scrolls into view inside the box (not the whole sidebar).
  useEffect(() => {
    const box = list.current?.parentElement
    const row = list.current?.querySelector<HTMLElement>(`[data-index="${focusedIndex}"]`)
    if (!box || !row) return
    const top = row.offsetTop - box.offsetTop
    if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTo({ top: top - box.clientHeight / 3, behavior: 'smooth' })
    }
  }, [focusedIndex])
  return (
    <List component="div" ref={list} dense disablePadding>
      {route.checkpoints.map((cp, i) => (
        <ListItemButton
          key={cp.index}
          data-index={cp.index}
          divider={i < route.checkpoints.length - 1}
          selected={cp.index === focusedIndex}
          onClick={() => focusCheckpoint({ routeId: route.id, index: cp.index })}
          sx={{
            display: 'grid',
            gridTemplateColumns: '4.5rem 1fr auto',
            alignItems: 'baseline',
            columnGap: 1.5,
            px: 1.5,
            py: 1,
            typography: 'body2',
            '&.Mui-selected': { bgcolor: tint(PRIMARY, 8) },
          }}
        >
          <Box sx={{ fontWeight: 600 }}>mile {Math.round(cp.mile)}</Box>
          <Box>
            <Box>{formatEta(cp.eta, timeZone)}</Box>
            <Box sx={{ typography: 'caption', color: 'text.secondary' }}>{conditions(cp)}</Box>
            {cp.level && cp.level !== 'low' && <Box sx={{ typography: 'caption' }}>{cp.reason}</Box>}
          </Box>
          <LevelTag level={cp.level} />
        </ListItemButton>
      ))}
    </List>
  )
})

function PlanFooter({ plan, timings }: { plan: Plan; timings: StageTiming[] | null }) {
  const [copied, setCopied] = useState(false)
  const total = timings?.reduce((sum, t) => sum + t.ms, 0) ?? 0
  const stage = (name: string) => timings?.find((t) => t.name === name)?.ms ?? 0
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
  return (
    <Box component="footer" sx={{ borderTop: 1, borderColor: 'divider', pt: 2, color: 'text.secondary' }}>
      <Typography variant="caption" component="p">
        {timings && timings.length > 0
          ? `Planned in ${seconds(total)}: routes ${seconds(stage('routing'))}, weather ${seconds(stage('weather'))}, scoring ${seconds(stage('scoring'))}.`
          : `Saved plan from ${new Date(plan.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. Its weather is the forecast from that time.`}
      </Typography>
      <Button
        size="small"
        startIcon={copied ? <Check size={15} /> : <Link2 size={15} />}
        sx={{ mt: 0.5, ml: -0.75 }}
        onClick={() => {
          void navigator.clipboard?.writeText(window.location.href).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 2000)
          })
        }}
      >
        {copied ? 'Link copied' : 'Copy link to this plan'}
      </Button>
    </Box>
  )
}
