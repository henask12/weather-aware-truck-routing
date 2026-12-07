import { History } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { riskLabel, riskVar } from '@/lib/risk'
import { useRecent, type RecentTrip } from '@/lib/recent'
import { formatDateTime } from '@/lib/time'
import { cn } from '@/lib/utils'

function TripLines({ trip }: { trip: RecentTrip }) {
  return (
    <span className="block min-w-0 text-left">
      <span className="block truncate text-sm font-semibold">
        {trip.origin} to {trip.destination}
      </span>
      <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-2 shrink-0 rounded-full" style={{ background: riskVar(trip.worst) }} aria-hidden />
        <span className="truncate">
          {formatDateTime(trip.departure, trip.timezone)}, {trip.loadLb.toLocaleString('en-US')} lb, route{' '}
          {trip.recommended} ({riskLabel(trip.worst)})
        </span>
      </span>
    </span>
  )
}

function TripButtons({ trips, currentId, onOpen }: { trips: RecentTrip[]; currentId: string | null; onOpen: (id: string) => void }) {
  return (
    <ul className="divide-y divide-border">
      {trips.map((trip) => (
        <li key={trip.id}>
          <button
            type="button"
            onClick={() => onOpen(trip.id)}
            aria-current={trip.id === currentId ? 'true' : undefined}
            className={cn(
              'flex w-full items-center gap-2 px-3 py-2.5 hover:bg-muted/70 focus-visible:bg-muted/70',
              trip.id === currentId && 'bg-primary/10',
            )}
          >
            <TripLines trip={trip} />
            {trip.id === currentId && <span className="ml-auto shrink-0 text-xs font-semibold text-primary">Open</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Header button: reopen any recent trip from anywhere in the app (a disclosure panel). */
export function RecentTripsMenu({ currentId, onOpen }: { currentId: string | null; onOpen: (id: string) => void }) {
  const trips = useRecent((s) => s.trips)
  const clear = useRecent((s) => s.clear)
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (trips.length === 0) return null
  return (
    <div ref={root} className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Recent trips"
        title="Recent trips"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <History />
      </Button>
      {open && (
        <div
          id={panelId}
          className="absolute top-full right-0 z-50 mt-1.5 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-xl"
        >
          <p className="px-3 pt-2.5 pb-1.5 text-xs font-semibold text-muted-foreground">Recent trips in this browser</p>
          <div className="max-h-[60vh] overflow-y-auto border-t border-border">
            <TripButtons
              trips={trips}
              currentId={currentId}
              onOpen={(id) => {
                setOpen(false)
                onOpen(id)
              }}
            />
          </div>
          <div className="border-t border-border px-3 py-1.5">
            <Button
              variant="link"
              size="sm"
              className="text-xs text-muted-foreground"
              onClick={() => {
                clear()
                setOpen(false)
              }}
            >
              Clear this list
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** On the new-trip screen: the latest trips, one click to reopen. */
export function RecentTripsList({ onOpen }: { onOpen: (id: string) => void }) {
  const trips = useRecent((s) => s.trips)
  if (trips.length === 0) return null
  return (
    <section aria-labelledby="recent-heading">
      <h2 id="recent-heading" className="mb-2 text-sm font-semibold text-muted-foreground">
        Recent trips
      </h2>
      <div className="overflow-hidden rounded-md border border-border bg-background">
        <TripButtons trips={trips.slice(0, 5)} currentId={null} onOpen={onOpen} />
      </div>
    </section>
  )
}
