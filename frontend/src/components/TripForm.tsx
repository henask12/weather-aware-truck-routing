import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useQuery } from '@tanstack/react-query'
import { ArrowDownUp } from 'lucide-react'
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react'
import { getRules, getTimezone } from '@/api/client'
import type { Interval, Place, PlanInput, RiskRules } from '@/api/types'
import { Field } from '@/components/Field'
import { PlaceInput } from '@/components/PlaceInput'
import { EXAMPLES, type Example } from '@/lib/examples'
import { loadHint, loadPresets } from '@/lib/rules'
import { browserTimeZone, defaultDepartureLocal, localInputValue, zoneAbbreviation } from '@/lib/time'

const DeparturePicker = lazy(() => import('@/components/DeparturePicker'))
const MAX_LOAD_LB = 100_000
const INTERVALS: Interval[] = [10, 25, 50]

interface TripFormProps {
  initial: PlanInput | null
  pending: boolean
  onSubmit: (input: PlanInput) => void
  onCancel?: () => void // shown when editing an open plan
}

export function TripForm({ initial, pending, onSubmit, onCancel }: TripFormProps) {
  const [origin, setOrigin] = useState<Place | null>(initial?.origin ?? null)
  const [destination, setDestination] = useState<Place | null>(initial?.destination ?? null)
  const [timezone, setTimezone] = useState(initial?.timezone ?? browserTimeZone())
  // An older plan's departure may have passed; then offer the next full hour instead.
  const [departure, setDeparture] = useState(() => {
    const zone = initial?.timezone ?? browserTimeZone()
    if (!initial || initial.departure_local < localInputValue(new Date(), zone)) return defaultDepartureLocal(zone)
    return initial.departure_local
  })
  const [departureEdited, setDepartureEdited] = useState(Boolean(initial))
  const [load, setLoad] = useState(String(initial?.load_lb ?? 35_000))
  const [interval, setCheckpointInterval] = useState<Interval>(initial?.interval_mi ?? 25)
  const [problems, setProblems] = useState<string[]>([])
  const [submitted, setSubmitted] = useState(false)
  const [openedAt] = useState(() => Date.now() / 1000)
  // The thresholds this server scores with (configurable), for the load hint and presets.
  const rules = useQuery({ queryKey: ['rules'], queryFn: getRules, staleTime: Infinity }).data

  // Departures are entered in the origin's local time, so look up its time zone.
  useEffect(() => {
    if (!origin) return
    let cancelled = false
    getTimezone(origin.lat, origin.lon)
      .then((info) => {
        if (cancelled) return
        setTimezone(info.timezone)
        if (!departureEdited) setDeparture(defaultDepartureLocal(info.timezone))
      })
      .catch(() => undefined) // keep the browser's zone; the helper text says which zone is used
    return () => {
      cancelled = true
    }
  }, [origin, departureEdited])

  function validate(): string[] {
    const found: string[] = []
    if (!origin) found.push('Choose where the trip starts from the suggestions.')
    if (!destination) found.push('Choose the destination from the suggestions.')
    if (origin && destination && origin.lat === destination.lat && origin.lon === destination.lon) {
      found.push('Start and destination are the same place.')
    }
    if (!departure) found.push('Set a departure time.')
    const pounds = Number(load)
    if (!Number.isInteger(pounds) || pounds < 1 || pounds > MAX_LOAD_LB) {
      found.push(`Load must be a whole number of pounds between 1 and ${MAX_LOAD_LB.toLocaleString('en-US')}.`)
    }
    return found
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    const found = validate()
    setProblems(found)
    if (found.length || !origin || !destination) return
    onSubmit({ origin, destination, departure_local: departure, timezone, load_lb: Number(load), interval_mi: interval })
  }

  function runExample(example: Example) {
    const departureLocal = defaultDepartureLocal(example.timezone)
    setOrigin(example.origin)
    setDestination(example.destination)
    setTimezone(example.timezone)
    setDeparture(departureLocal)
    setDepartureEdited(false)
    setLoad(String(example.load_lb))
    setProblems([])
    onSubmit({
      origin: example.origin,
      destination: example.destination,
      departure_local: departureLocal,
      timezone: example.timezone,
      load_lb: example.load_lb,
      interval_mi: interval,
    })
  }

  const zone = zoneAbbreviation(openedAt, timezone)
  const departureHelp = `Local time at the start (${zone}, ${timezone.replaceAll('_', ' ')})`
  return (
    <Stack component="form" onSubmit={submit} noValidate spacing={2.5}>
      {/* Full-width fields like the rest of the form; the swap button sits centred on the gap between them. */}
      <Stack spacing={2} sx={{ position: 'relative' }}>
        <PlaceInput id="origin" label="From" value={origin} onChange={setOrigin} invalid={submitted && !origin} />
        <PlaceInput
          id="destination"
          label="To"
          value={destination}
          onChange={setDestination}
          invalid={submitted && !destination}
        />
        <Tooltip title="Swap start and destination">
          <IconButton
            size="small"
            aria-label="Swap start and destination"
            onClick={() => {
              setOrigin(destination)
              setDestination(origin)
            }}
            sx={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              zIndex: 1,
              border: 1,
              borderColor: 'divider',
              bgcolor: 'background.paper',
              boxShadow: 1,
              '&:hover': { bgcolor: 'muted' },
            }}
          >
            <ArrowDownUp size={16} />
          </IconButton>
        </Tooltip>
      </Stack>

      {/* MUI's date-time picker loads on demand (its own chunk); a plain field holds the place. */}
      <Suspense
        fallback={<Field id="departure" label="Departure" value={departure} helperText={departureHelp} readOnly />}
      >
        <DeparturePicker
          value={departure}
          timeZone={timezone}
          helperText={departureHelp}
          onChange={(next) => {
            setDeparture(next)
            setDepartureEdited(true)
          }}
        />
      </Suspense>

      <LoadField load={load} setLoad={setLoad} rules={rules} />

      <Box>
        <Typography id="interval-label" variant="body2" sx={{ fontWeight: 600, mb: 0.75 }}>
          Check the weather every
        </Typography>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={interval}
          onChange={(_, next: Interval | null) => next && setCheckpointInterval(next)}
          aria-labelledby="interval-label"
        >
          {INTERVALS.map((miles) => (
            <ToggleButton key={miles} value={miles}>
              {miles} mi
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Box>

      {problems.length > 0 && (
        <Alert severity="error" variant="outlined">
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </Box>
        </Alert>
      )}

      <Stack direction="row" spacing={1}>
        <Button type="submit" variant="contained" size="large" fullWidth loading={pending} loadingPosition="start">
          {pending ? 'Planning routes…' : 'Plan routes'}
        </Button>
        {onCancel && !pending && (
          <Button variant="outlined" size="large" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </Stack>

      {!initial && (
        <Box>
          <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
            Or try an example trip:
          </Typography>
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
            {EXAMPLES.map((example) => (
              <Chip
                key={example.name}
                label={example.name}
                variant="outlined"
                disabled={pending}
                onClick={() => runExample(example)}
              />
            ))}
          </Stack>
        </Box>
      )}
    </Stack>
  )
}

function LoadField({ load, setLoad, rules }: { load: string; setLoad: (value: string) => void; rules?: RiskRules }) {
  const presets = loadPresets(rules)
  const pounds = Number(load)
  return (
    <Box>
      <Stack direction="row" spacing={1}>
        <Field
          id="load"
          label="Load (lb)"
          value={load}
          onChange={(event) => setLoad(event.target.value.replace(/[^\d]/g, ''))}
          sx={{ width: 118, flexShrink: 0 }}
          slotProps={{ htmlInput: { inputMode: 'numeric', 'aria-describedby': 'load-hint' } }}
        />
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={presets.includes(pounds) ? pounds : null}
          onChange={(_, next: number | null) => next && setLoad(String(next))}
          aria-label="Common loads"
        >
          {presets.map((preset) => (
            <ToggleButton key={preset} value={preset} sx={{ px: 0.5 }}>
              {preset.toLocaleString('en-US')}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>
      <Typography id="load-hint" variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.75, mx: 1.75 }}>
        {loadHint(rules)}
      </Typography>
    </Box>
  )
}
