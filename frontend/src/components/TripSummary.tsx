import { Pencil } from 'lucide-react'
import type { PlanInput } from '@/api/types'
import { Button } from '@/components/ui/button'

/** The trip of the open plan, compact, so the results start near the top. The markers match the map's. */
export function TripSummary({ trip, onEdit }: { trip: PlanInput; onEdit: () => void }) {
  return (
    <section aria-label="Trip" className="flex items-start gap-3">
      <ol className="relative min-w-0 flex-1 space-y-2 text-sm font-semibold">
        <span className="absolute top-3 bottom-3 left-[7px] w-0.5 bg-border" aria-hidden />
        <li className="relative flex items-center gap-3">
          <span className="size-4 shrink-0 rounded-full border-[3px] border-ink bg-white" aria-hidden />
          <span className="sr-only">From </span>
          <span className="truncate">{trip.origin.label}</span>
        </li>
        <li className="relative flex items-center gap-3">
          <span className="mx-0.5 size-3 shrink-0 rounded-[2px] bg-ink" aria-hidden />
          <span className="sr-only">To </span>
          <span className="truncate">{trip.destination.label}</span>
        </li>
      </ol>
      <Button variant="outline" size="sm" onClick={onEdit}>
        <Pencil /> Edit trip
      </Button>
    </section>
  )
}
