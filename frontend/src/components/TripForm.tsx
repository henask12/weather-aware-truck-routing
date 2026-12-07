import { ArrowDownUp } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { getTimezone } from '@/api/client'
import type { Interval, Place, PlanInput } from '@/api/types'
import { PlaceInput } from '@/components/PlaceInput'
import { EXAMPLES, type Example } from '@/lib/examples'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { browserTimeZone, defaultDepartureLocal, localInputValue, zoneAbbreviation } from '@/lib/time'

const LOAD_PRESETS = [20_000, 35_000, 45_000]
const MAX_LOAD_LB = 100_000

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
      .catch(() => undefined) // keep the browser's zone; the label says which zone is used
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
    onSubmit({
      origin,
      destination,
      departure_local: departure,
      timezone,
      load_lb: Number(load),
      interval_mi: interval,
    })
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
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div className="relative space-y-1">
        <PlaceInput
          id="origin"
          label="From"
          placeholder="City or address"
          value={origin}
          onChange={setOrigin}
          invalid={submitted && !origin}
        />
        <PlaceInput
          id="destination"
          label="To"
          placeholder="City or address"
          value={destination}
          onChange={setDestination}
          invalid={submitted && !destination}
        />
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-[3.4rem] right-1 size-8 bg-background"
          aria-label="Swap start and destination"
          onClick={() => {
            setOrigin(destination)
            setDestination(origin)
          }}
        >
          <ArrowDownUp />
        </Button>
      </div>

      <div>
        <label htmlFor="departure" className="mb-1 block text-sm font-semibold">
          Departure
        </label>
        <Input
          id="departure"
          type="datetime-local"
          value={departure}
          onChange={(event) => {
            setDeparture(event.target.value)
            setDepartureEdited(true)
          }}
        />
        <p className="mt-1 text-xs text-muted-foreground">
          Local time at the start ({zone}, {timezone.replaceAll('_', ' ')})
        </p>
      </div>

      <div>
        <label htmlFor="load" className="mb-1 block text-sm font-semibold">
          Load weight (lb)
        </label>
        <div className="flex gap-2">
          <Input
            id="load"
            inputMode="numeric"
            value={load}
            onChange={(event) => setLoad(event.target.value.replace(/[^\d]/g, ''))}
            className="w-28"
            aria-describedby="load-hint"
          />
          {LOAD_PRESETS.map((preset) => (
            <Button
              key={preset}
              variant={Number(load) === preset ? 'primary' : 'outline'}
              size="sm"
              className="h-10 flex-1 px-2"
              onClick={() => setLoad(String(preset))}
            >
              {preset.toLocaleString('en-US')}
            </Button>
          ))}
        </div>
        <p id="load-hint" className="mt-1 text-xs text-muted-foreground">
          Heavy loads raise wind risk: over 40,000 lb, 35–44 mph is Severe; over 30,000 lb, 45–54 mph is No
          Travel.
        </p>
      </div>

      <div>
        <span id="interval-label" className="mb-1 block text-sm font-semibold">
          Check the weather every
        </span>
        <Segmented
          label="Checkpoint interval"
          value={String(interval)}
          onChange={(value) => setCheckpointInterval(Number(value) as Interval)}
          options={[
            { value: '10', label: '10 mi' },
            { value: '25', label: '25 mi' },
            { value: '50', label: '50 mi' },
          ]}
          className="w-full"
        />
      </div>

      {problems.length > 0 && (
        <ul className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="lg" className="flex-1" disabled={pending}>
          {pending ? 'Planning routes…' : 'Plan routes'}
        </Button>
        {onCancel && !pending && (
          <Button variant="outline" size="lg" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>

      {!initial && (
        <div className="text-sm">
          <p className="mb-2 text-muted-foreground">Or try an example trip:</p>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((example) => (
              <Button key={example.name} variant="outline" size="sm" disabled={pending} onClick={() => runExample(example)}>
                {example.name}
              </Button>
            ))}
          </div>
        </div>
      )}
    </form>
  )
}
