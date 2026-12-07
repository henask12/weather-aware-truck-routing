import { AlertTriangle, Check, Link2, Star } from 'lucide-react'
import { useState } from 'react'
import type { Checkpoint, Plan, PlanRoute, StageTiming } from '@/api/types'
import { LevelTag } from '@/components/LevelTag'
import { RoadShields } from '@/components/RoadShield'
import { Button } from '@/components/ui/button'
import { formatDuration, formatMiles } from '@/lib/format'
import { RISK_LEVELS, riskLabel, riskVar } from '@/lib/risk'
import { formatDateTime, formatEta } from '@/lib/time'
import { cn } from '@/lib/utils'
import { useUi } from '@/state/store'

interface ResultsPanelProps {
  plan: Plan
  timings: StageTiming[] | null
}

export function ResultsPanel({ plan, timings }: ResultsPanelProps) {
  const selectedId = useUi((s) => s.selectedRouteId) ?? plan.recommended_route_id
  const routes = [...plan.routes].sort((a, b) => a.rank - b.rank)
  const recommended = plan.routes.find((r) => r.id === plan.recommended_route_id) ?? routes[0]
  const selected = plan.routes.find((r) => r.id === selectedId) ?? recommended
  const tz = plan.request.timezone

  return (
    <div className="space-y-6">
      <Recommendation plan={plan} route={recommended} />

      <section aria-labelledby="routes-heading">
        <h2 id="routes-heading" className="mb-2 text-sm font-semibold text-muted-foreground">
          {plan.routes.length === 1 ? 'Route' : `${plan.routes.length} routes, best first`}
        </h2>
        <ol className="divide-y divide-border overflow-hidden rounded-md border border-border bg-background">
          {routes.map((route) => (
            <RouteRow key={route.id} route={route} timeZone={tz} selected={route.id === selected.id} />
          ))}
        </ol>
      </section>

      <CheckpointList route={selected} plan={plan} />

      <PlanFooter plan={plan} timings={timings} />
    </div>
  )
}

function Recommendation({ plan, route }: { plan: Plan; route: PlanRoute }) {
  const tz = plan.request.timezone
  return (
    <section aria-labelledby="recommendation-heading" className="space-y-3">
      {plan.no_safe_route && (
        <div role="alert" className="flex gap-2 rounded-md border border-risk-no-travel/40 bg-risk-no-travel/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-risk-no-travel" />
          <p>
            Every route crosses No Travel conditions in this window. Route {route.id} has the least; a later
            departure may be safer.
          </p>
        </div>
      )}
      <div>
        <p className="text-sm text-muted-foreground">
          Leaving {formatDateTime(plan.departure, tz)} with {plan.request.load_lb.toLocaleString('en-US')} lb
        </p>
        <h2 id="recommendation-heading" className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-bold">
          <span>Take route {route.id}</span>
          <RoadShields names={route.road_names} />
        </h2>
        <p className="mt-1 text-sm">
          {formatMiles(route.distance_mi)} in {formatDuration(route.duration_s)}, arriving{' '}
          {formatEta(route.arrival, tz)}
        </p>
        {plan.routes.length > 1 && <p className="mt-2 text-sm text-muted-foreground">{route.reason}</p>}
      </div>
      {plan.warnings.map((warning) => (
        <p key={warning} className="rounded-md bg-muted p-3 text-sm">
          {warning}
        </p>
      ))}
    </section>
  )
}

function RouteRow({ route, timeZone, selected }: { route: PlanRoute; timeZone: string; selected: boolean }) {
  const selectRoute = useUi((s) => s.selectRoute)
  const hoverRoute = useUi((s) => s.hoverRoute)
  const hazards = RISK_LEVELS.filter((level) => level !== 'low' && route.miles_by_level[level] > 0)
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => selectRoute(route.id)}
        onMouseEnter={() => hoverRoute(route.id)}
        onMouseLeave={() => hoverRoute(null)}
        onFocus={() => hoverRoute(route.id)}
        onBlur={() => hoverRoute(null)}
        className={cn(
          'relative w-full px-4 py-3 text-left transition-colors hover:bg-muted/60',
          route.recommended && 'bg-primary/[0.04]',
          selected && 'bg-primary/10 before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-primary',
        )}
      >
        <div className="flex items-center gap-3">
          <span
            className={cn(
              'grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold',
              route.recommended ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
            )}
          >
            {route.id}
          </span>
          <span className="flex min-w-0 flex-col items-start gap-1">
            {route.recommended && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground">
                <Star className="size-3 fill-current" aria-hidden /> Recommended
              </span>
            )}
            <RoadShields names={route.road_names} />
          </span>
          <span className="ml-auto text-right text-sm leading-tight">
            <span className="block font-semibold">{formatDuration(route.duration_s)}</span>
            <span className="block text-muted-foreground">{formatMiles(route.distance_mi)}</span>
          </span>
        </div>
        <RiskStrip route={route} className="mt-3" />
        <p className="mt-1.5 text-xs text-muted-foreground">
          {hazards.length === 0
            ? 'Low risk the whole way'
            : hazards.map((level) => `${formatMiles(route.miles_by_level[level])} ${riskLabel(level)}`).join(', ')}
          {route.miles_by_level.unknown > 0 && `, ${formatMiles(route.miles_by_level.unknown)} without forecast`}
          <span className="sr-only">. Arrives {formatEta(route.arrival, timeZone)}.</span>
        </p>
        {!route.recommended && <p className="mt-1 text-xs">{route.reason}</p>}
      </button>
    </li>
  )
}

/** The route as a strip from start to destination, coloured by each checkpoint's stretch. */
function RiskStrip({ route, className }: { route: PlanRoute; className?: string }) {
  return (
    <div
      className={cn('flex h-2.5 w-full overflow-hidden rounded-full bg-muted', className)}
      role="img"
      aria-label={`Risk along route ${route.id}, start to destination`}
    >
      {route.checkpoints.map((cp) => (
        <span
          key={cp.index}
          style={{ width: `${(cp.covered_mi / route.distance_mi) * 100}%`, background: riskVar(cp.level) }}
        />
      ))}
    </div>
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

function CheckpointList({ route, plan }: { route: PlanRoute; plan: Plan }) {
  const focused = useUi((s) => s.focusedCheckpoint)
  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  const tz = plan.request.timezone
  return (
    <section aria-labelledby="checkpoints-heading">
      <h2 id="checkpoints-heading" className="mb-2 text-sm font-semibold text-muted-foreground">
        Route {route.id} checkpoints, every {plan.request.interval_mi} miles at the truck's arrival time
      </h2>
      <ol className="divide-y divide-border rounded-md border border-border bg-background text-sm">
        {route.checkpoints.map((cp) => {
          const isFocused = focused?.routeId === route.id && focused.index === cp.index
          return (
            <li key={cp.index}>
              <button
                type="button"
                onClick={() => focusCheckpoint({ routeId: route.id, index: cp.index })}
                className={cn(
                  'grid w-full grid-cols-[4.5rem_1fr_auto] items-baseline gap-x-3 px-3 py-2 text-left hover:bg-muted/60',
                  isFocused && 'bg-primary/5',
                )}
              >
                <span className="font-semibold">mile {Math.round(cp.mile)}</span>
                <span>
                  <span className="block">{formatEta(cp.eta, tz)}</span>
                  <span className="block text-xs text-muted-foreground">{conditions(cp)}</span>
                  {cp.level && cp.level !== 'low' && <span className="block text-xs">{cp.reason}</span>}
                </span>
                <LevelTag level={cp.level} />
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function PlanFooter({ plan, timings }: { plan: Plan; timings: StageTiming[] | null }) {
  const [copied, setCopied] = useState(false)
  const total = timings?.reduce((sum, t) => sum + t.ms, 0) ?? 0
  const describe = (name: string) => timings?.find((t) => t.name === name)?.ms ?? 0
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
  return (
    <footer className="space-y-2 border-t border-border pt-4 text-xs text-muted-foreground">
      {timings && timings.length > 0 ? (
        <p>
          Planned in {seconds(total)}: routes {seconds(describe('routing'))}, weather {seconds(describe('weather'))},
          scoring {seconds(describe('scoring'))}.
        </p>
      ) : (
        <p>
          Saved plan from{' '}
          {new Date(plan.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. Its
          weather is the forecast from that time.
        </p>
      )}
      <Button
        variant="link"
        size="sm"
        onClick={() => {
          void navigator.clipboard?.writeText(window.location.href).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 2000)
          })
        }}
      >
        {copied ? <Check /> : <Link2 />}
        {copied ? 'Link copied' : 'Copy link to this plan'}
      </Button>
    </footer>
  )
}

