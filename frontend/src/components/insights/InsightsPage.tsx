import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { getStats } from '@/api/client'
import type { RiskKey, Stats } from '@/api/types'
import { ThemeToggle } from '@/components/ThemeToggle'
import { compact, inkOn, niceTicks, percent, seconds } from '@/lib/chart'
import { RISK_LEVELS, riskColor, riskLabel, riskVar } from '@/lib/risk'
import { useResolvedTheme } from '@/lib/theme'
import { tint } from '@/theme'

// How this server's plans turn out: GET /api/stats, recomputed at most once a minute.
// Charts are plain HTML: a column chart, a segmented bar and meter rows, each with its
// numbers in text and a table view.

const PRIMARY = 'var(--mui-palette-primary-main)'
const TRACK = tint(PRIMARY, 18) // a meter's empty track: a lighter step of the fill's hue

export default function InsightsPage({ onBack }: { onBack: () => void }) {
  const stats = useQuery({ queryKey: ['stats'], queryFn: getStats, staleTime: 60_000, refetchInterval: 60_000 })

  return (
    <Box sx={{ minHeight: '100dvh', bgcolor: 'concrete' }}>
      <Box
        component="header"
        sx={{ borderBottom: 1, borderColor: 'divider', bgcolor: 'background.default', position: 'sticky', top: 0, zIndex: 1 }}
      >
        <Stack direction="row" spacing={1} sx={{ maxWidth: 1120, mx: 'auto', px: { xs: 1.5, sm: 3 }, py: 1.5, alignItems: 'center' }}>
          <Tooltip title="Back to the planner">
            <IconButton aria-label="Back to the planner" onClick={onBack} edge="start">
              <ArrowLeft size={20} />
            </IconButton>
          </Tooltip>
          <Typography variant="h1" sx={{ flex: 1 }}>
            Insights
          </Typography>
          <ThemeToggle />
        </Stack>
      </Box>

      <Box component="main" sx={{ maxWidth: 1120, mx: 'auto', px: { xs: 1.5, sm: 3 }, py: 3 }}>
        {stats.isPending && <LoadingState />}
        {stats.isError && (
          <Alert
            severity="error"
            variant="outlined"
            action={
              <Button color="inherit" size="small" onClick={() => void stats.refetch()}>
                Try again
              </Button>
            }
          >
            {stats.error.message}
          </Alert>
        )}
        {stats.data && stats.data.total_plans === 0 && <EmptyState onBack={onBack} />}
        {stats.data && stats.data.total_plans > 0 && <Dashboard stats={stats.data} />}
      </Box>
    </Box>
  )
}

function Dashboard({ stats }: { stats: Stats }) {
  const recent = stats.per_day.reduce((sum, day) => sum + day.plans, 0)
  const total = stats.planning_ms.total
  return (
    <Stack spacing={2}>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        From the {compact(stats.sample)} most recent plans on this server; plans per day covers the last{' '}
        {stats.per_day.length} days. Updated{' '}
        {new Date(stats.generated_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.
      </Typography>

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' } }}>
        <StatTile
          label="Weather changed the pick"
          value={percent(stats.weather_changed_pick.share)}
          note={`${compact(stats.weather_changed_pick.count)} plans recommend a route other than the fastest`}
        />
        <StatTile label="Plans" value={compact(stats.total_plans)} note={`${compact(recent)} in the last ${stats.per_day.length} days`} />
        <StatTile
          label="Heavy-load rule applied"
          value={compact(stats.load_rule_plans)}
          note="plans where the load raised the wind risk"
        />
        <StatTile
          label="Median planning time"
          value={total ? seconds(total.p50) : 'None'}
          note={total ? `9 in 10 plans finish within ${seconds(total.p90)}` : 'no timed plans yet'}
        />
      </Box>

      <Box sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { xs: '1fr', md: '3fr 2fr' } }}>
        <PlansPerDay days={stats.per_day} />
        <RiskMix counts={stats.recommended_worst_level} noSafeRoute={stats.no_safe_route_plans} />
      </Box>

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' } }}>
        <PlanningTime timing={stats.planning_ms} />
        <TopTrips trips={stats.top_trips} />
        <RoutesFound found={stats.routes_found} sample={stats.sample} />
      </Box>
    </Stack>
  )
}

function Card({ title, note, action, children }: { title: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" sx={{ p: 2.5, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mb: 2 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle1" component="h2" sx={{ lineHeight: 1.3 }}>
            {title}
          </Typography>
          {note && (
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.25 }}>
              {note}
            </Typography>
          )}
        </Box>
        {action}
      </Stack>
      {children}
    </Paper>
  )
}

function StatTile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
      <Typography sx={{ fontSize: '1.875rem', fontWeight: 600, lineHeight: 1.2, mt: 0.5 }}>{value}</Typography>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
        {note}
      </Typography>
    </Paper>
  )
}

function TableToggle({ table, onToggle }: { table: boolean; onToggle: () => void }) {
  return (
    <Button size="small" onClick={onToggle} sx={{ flexShrink: 0, mt: -0.5 }}>
      {table ? 'Show chart' : 'Show table'}
    </Button>
  )
}

const dayLabel = (iso: string, style: 'short' | 'long' = 'short') =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(style === 'long' && { weekday: 'short' }),
  })

const plansText = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'plan' : 'plans'}`

/** Single-series column chart: one blue, the peak labelled on its cap, the rest on hover. */
function PlansPerDay({ days }: { days: Stats['per_day'] }) {
  const [table, setTable] = useState(false)
  const max = Math.max(...days.map((d) => d.plans))
  const ticks = niceTicks(max)
  const top = ticks.at(-1) ?? 1
  const peak = days.findIndex((d) => d.plans === max)
  const last = days.length - 1
  const summary = `Plans per day, ${dayLabel(days[0].date)} to ${dayLabel(days[last].date)}: peak ${plansText(max)} on ${dayLabel(days[peak].date)}.`

  return (
    <Card title="Plans per day" action={<TableToggle table={table} onToggle={() => setTable(!table)} />}>
      {table ? (
        <DataTable
          head={['Day', 'Plans']}
          rows={days.map((d) => [dayLabel(d.date, 'long'), d.plans.toLocaleString('en-US')])}
        />
      ) : (
        <Box role="img" aria-label={summary} sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1 }}>
          {/* y axis: round ticks, hairline grid */}
          <Box sx={{ position: 'relative', height: 180, minWidth: 20 }} aria-hidden>
            {ticks.map((tick) => (
              <Box
                key={tick}
                sx={{ position: 'absolute', right: 0, transform: 'translateY(50%)', fontSize: 11, color: 'text.secondary' }}
                style={{ bottom: `${(tick / top) * 100}%` }}
              >
                {compact(tick)}
              </Box>
            ))}
          </Box>
          <Box sx={{ position: 'relative', height: 180 }}>
            {ticks.map((tick) => (
              <Box
                key={tick}
                aria-hidden
                sx={{ position: 'absolute', left: 0, right: 0, height: '1px', bgcolor: 'divider' }}
                style={{ bottom: `${(tick / top) * 100}%` }}
              />
            ))}
            <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'stretch' }}>
              {days.map((day, i) => (
                <Tooltip key={day.date} title={`${dayLabel(day.date, 'long')}: ${plansText(day.plans)}`} placement="top" disableInteractive>
                  <Box
                    aria-hidden
                    sx={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'flex-end',
                      justifyContent: 'center',
                      borderRadius: 1,
                      '&:hover': { bgcolor: tint('var(--mui-palette-text-primary)', 5) },
                      '&:hover > .bar': { bgcolor: 'primary.dark' },
                    }}
                  >
                    <Box
                      className="bar"
                      sx={{ position: 'relative', width: '60%', maxWidth: 24, bgcolor: 'primary.main', borderRadius: '4px 4px 0 0' }}
                      style={{ height: `${(day.plans / top) * 100}%` }}
                    >
                      {i === peak && max > 0 && (
                        <Box
                          sx={{
                            position: 'absolute',
                            bottom: '100%',
                            left: '50%',
                            transform: 'translateX(-50%)',
                            pb: 0.25,
                            fontSize: 11,
                            fontWeight: 600,
                            color: 'text.primary',
                          }}
                        >
                          {compact(max)}
                        </Box>
                      )}
                    </Box>
                  </Box>
                </Tooltip>
              ))}
            </Box>
          </Box>
          <span />
          <Box sx={{ display: 'flex', mt: 0.75 }} aria-hidden>
            {days.map((day, i) => (
              <Box key={day.date} sx={{ flex: 1, textAlign: 'center', fontSize: 11, color: 'text.secondary', whiteSpace: 'nowrap' }}>
                {(last - i) % 3 === 0 ? (i === last ? 'Today' : dayLabel(day.date)) : ''}
              </Box>
            ))}
          </Box>
        </Box>
      )}
    </Card>
  )
}

const MIX_ORDER: (RiskKey | 'unknown')[] = [...RISK_LEVELS, 'unknown']

/** One whole split into parts: the recommended route's worst level, across plans. */
function RiskMix({ counts, noSafeRoute }: { counts: Stats['recommended_worst_level']; noSafeRoute: number }) {
  const [table, setTable] = useState(false)
  const theme = useResolvedTheme()
  const bar = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = bar.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [table])

  const total = MIX_ORDER.reduce((sum, level) => sum + counts[level], 0)
  const parts = MIX_ORDER.filter((level) => counts[level] > 0).map((level) => ({
    level,
    name: level === 'unknown' ? 'No forecast' : riskLabel(level),
    count: counts[level],
    share: total ? counts[level] / total : 0,
  }))
  const described = parts.map((p) => `${p.name} ${plansText(p.count)} (${percent(p.share)})`).join(', ')

  return (
    <Card
      title="Worst risk on the recommended route"
      note={`Share of plans. ${noSafeRoute ? `${plansText(noSafeRoute)} had no route free of No Travel.` : 'Every plan found a route free of No Travel.'}`}
      action={<TableToggle table={table} onToggle={() => setTable(!table)} />}
    >
      {table ? (
        <DataTable
          head={['Worst level', 'Plans', 'Share']}
          rows={parts.map((p) => [p.name, p.count.toLocaleString('en-US'), percent(p.share)])}
        />
      ) : (
        <>
          <Box ref={bar} role="img" aria-label={`Worst risk on the recommended route: ${described}`} sx={{ display: 'flex', gap: '2px', height: 28 }}>
            {parts.map((part) => {
              const fill = riskColor(part.level === 'unknown' ? null : part.level, theme)
              const label = percent(part.share)
              const fits = part.share * width >= label.length * 7.5 + 12
              return (
                <Tooltip key={part.level} title={`${part.name}: ${plansText(part.count)} (${label})`} placement="top" disableInteractive>
                  <Box
                    sx={{
                      flexGrow: part.count,
                      flexBasis: 0,
                      minWidth: 2,
                      borderRadius: 1,
                      display: 'flex',
                      alignItems: 'center',
                      px: 0.75,
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                    style={{ background: fill, color: inkOn(fill) }}
                  >
                    {fits ? label : ''}
                  </Box>
                </Tooltip>
              )
            })}
          </Box>
          <Box component="ul" sx={{ m: 0, mt: 1.5, p: 0, listStyle: 'none', display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}>
            {parts.map((part) => (
              <Box component="li" key={part.level} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, typography: 'caption' }}>
                <Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '2px', bgcolor: riskVar(part.level === 'unknown' ? null : part.level) }} />
                {part.name}
              </Box>
            ))}
          </Box>
        </>
      )}
    </Card>
  )
}

const STAGE_NAMES: [keyof Omit<Stats['planning_ms'], 'sample'>, string][] = [
  ['routing', 'Routes'],
  ['weather', 'Weather'],
  ['scoring', 'Scoring'],
  ['total', 'Total'],
]

/** Median and 90th percentile per stage: a solid bar to the median, a lighter one on to the 90th. */
function PlanningTime({ timing }: { timing: Stats['planning_ms'] }) {
  const rows = STAGE_NAMES.flatMap(([key, name]) => {
    const value = timing[key]
    return value ? [{ name, ...value }] : []
  })
  const top = Math.max(1, ...rows.map((r) => r.p90))
  return (
    <Card title="Planning time" note={`Server time per stage, from ${plansText(timing.sample)}.`}>
      {rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          No timed plans yet.
        </Typography>
      ) : (
        <>
          <Stack direction="row" spacing={2} sx={{ mb: 1.5, typography: 'caption' }}>
            <LegendKey color={PRIMARY} label="Median" />
            <LegendKey color={tint(PRIMARY, 35)} label="90th percentile" />
          </Stack>
          <Box
            component="table"
            sx={{ width: 1, borderCollapse: 'collapse', typography: 'caption', '& td, & th': { p: 0, py: 0.75 } }}
          >
            <Box component="thead" sx={{ color: 'text.secondary', '& th': { fontWeight: 400, textAlign: 'right', pl: 1.5 } }}>
              <tr>
                <Box component="th" sx={{ textAlign: 'left !important', pl: '0 !important' }}>
                  Stage
                </Box>
                <th style={{ width: '45%' }} aria-hidden />
                <th>Median</th>
                <th>90th</th>
              </tr>
            </Box>
            <tbody>
              {rows.map((row) => (
                <Box component="tr" key={row.name} sx={row.name === 'Total' ? { '& td': { fontWeight: 600 } } : undefined}>
                  <td>{row.name}</td>
                  <td aria-hidden>
                    <Box sx={{ display: 'flex', gap: '2px', height: 10 }}>
                      <Box sx={{ bgcolor: PRIMARY, borderRadius: row.p90 > row.p50 ? 0 : '0 4px 4px 0' }} style={{ width: `${(row.p50 / top) * 100}%` }} />
                      {row.p90 > row.p50 && (
                        <Box sx={{ bgcolor: tint(PRIMARY, 35), borderRadius: '0 4px 4px 0' }} style={{ width: `${((row.p90 - row.p50) / top) * 100}%` }} />
                      )}
                    </Box>
                  </td>
                  <Box component="td" sx={{ textAlign: 'right', pl: 1.5, whiteSpace: 'nowrap' }}>
                    {seconds(row.p50)}
                  </Box>
                  <Box component="td" sx={{ textAlign: 'right', pl: 1.5, whiteSpace: 'nowrap' }}>
                    {seconds(row.p90)}
                  </Box>
                </Box>
              ))}
            </tbody>
          </Box>
        </>
      )}
    </Card>
  )
}

function LegendKey({ color, label }: { color: string; label: string }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
      <Box aria-hidden sx={{ width: 14, height: 8, borderRadius: '2px', bgcolor: color }} />
      {label}
    </Box>
  )
}

/** Label, value and a thin bar on a lighter track of the same blue. */
function MeterList({ rows, max }: { rows: { key: string; label: string; value: number; text: string }[]; max: number }) {
  return (
    <Stack component="ul" spacing={1.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {rows.map((row) => (
        <li key={row.key}>
          <Stack direction="row" spacing={1} sx={{ typography: 'body2', mb: 0.5 }}>
            <Box sx={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.label}>
              {row.label}
            </Box>
            <Box sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{row.text}</Box>
          </Stack>
          <Box aria-hidden sx={{ height: 8, borderRadius: 4, bgcolor: TRACK, overflow: 'hidden' }}>
            <Box sx={{ height: 1, borderRadius: 4, bgcolor: PRIMARY }} style={{ width: `${max ? (row.value / max) * 100 : 0}%` }} />
          </Box>
        </li>
      ))}
    </Stack>
  )
}

function TopTrips({ trips }: { trips: Stats['top_trips'] }) {
  const max = Math.max(0, ...trips.map((t) => t.plans))
  return (
    <Card title="Most planned trips" note="Same start and destination, any departure.">
      <MeterList
        max={max}
        rows={trips.map((t) => ({
          key: `${t.origin}|${t.destination}`,
          label: `${t.origin} to ${t.destination}`,
          value: t.plans,
          text: t.plans.toLocaleString('en-US'),
        }))}
      />
    </Card>
  )
}

function RoutesFound({ found, sample }: { found: Stats['routes_found']; sample: number }) {
  const rows = Object.entries(found)
    .sort(([a], [b]) => Number(b) - Number(a))
    .map(([routes, plans]) => ({
      key: routes,
      label: `${routes} ${routes === '1' ? 'route' : 'routes'}`,
      value: plans,
      text: percent(sample ? plans / sample : 0),
    }))
  return (
    <Card title="Distinct routes found" note="Plans with three truly different routes, or fewer when the roads allow no more.">
      <MeterList rows={rows} max={sample} />
    </Card>
  )
}

function DataTable({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <Box sx={{ maxHeight: 260, overflowY: 'auto' }}>
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            {head.map((cell, i) => (
              <TableCell key={cell} align={i === 0 ? 'left' : 'right'} sx={{ bgcolor: 'background.paper' }}>
                {cell}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row[0]}>
              {row.map((cell, i) => (
                <TableCell key={head[i]} align={i === 0 ? 'left' : 'right'}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  )
}

function LoadingState() {
  return (
    <Stack spacing={2} aria-busy aria-label="Loading insights">
      <Skeleton width={360} />
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' } }}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} variant="rounded" height={112} />
        ))}
      </Box>
      <Skeleton variant="rounded" height={280} />
    </Stack>
  )
}

function EmptyState({ onBack }: { onBack: () => void }) {
  return (
    <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
      <Typography variant="subtitle1" component="h2">
        No plans yet
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, mb: 2 }}>
        Plan a trip and its numbers show up here.
      </Typography>
      <Button variant="contained" onClick={onBack}>
        Plan a trip
      </Button>
    </Paper>
  )
}
