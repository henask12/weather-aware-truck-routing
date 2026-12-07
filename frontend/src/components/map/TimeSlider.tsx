import { Pause, Play } from 'lucide-react'
import { Slider } from 'radix-ui'
import { useEffect, useRef } from 'react'
import type { Plan } from '@/api/types'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/time'
import { MAX_HOURS, useUi } from '@/state/store'

const HOURS_PER_SECOND = 4 // play speed: the 48-hour window in 12 seconds
const TICKS = [0, 6, 12, 18, 24, 30, 36, 42, 48]

export function TimeSlider({ plan }: { plan: Plan }) {
  const hours = useUi((s) => s.hours)
  const playing = useUi((s) => s.playing)
  const setHours = useUi((s) => s.setHours)
  const setPlaying = useUi((s) => s.setPlaying)
  const selectedId = useUi((s) => s.selectedRouteId) ?? plan.recommended_route_id
  const lastFrame = useRef<number | null>(null)

  // Play: advance with requestAnimationFrame so motion stays smooth at any frame rate.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const step = (now: number) => {
      const elapsed = lastFrame.current === null ? 0 : (now - lastFrame.current) / 1000
      lastFrame.current = now
      const next = useUi.getState().hours + elapsed * HOURS_PER_SECOND
      if (next >= MAX_HOURS) {
        setHours(MAX_HOURS)
        setPlaying(false)
        return
      }
      setHours(next)
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(frame)
      lastFrame.current = null
    }
  }, [playing, setHours, setPlaying])

  const selected = plan.routes.find((r) => r.id === selectedId)
  const arrivalHours = selected ? selected.duration_s / 3600 : null
  const tz = plan.request.timezone

  return (
    <div className="rounded-lg border border-border bg-background/95 px-3 pt-2 pb-1.5 shadow-lg backdrop-blur sm:px-4 sm:pt-3 sm:pb-2">
      <div className="mb-1.5 flex items-center gap-3 sm:mb-2">
        <Button
          size="icon"
          variant="primary"
          aria-label={playing ? 'Pause' : 'Play the next 48 hours'}
          onClick={() => {
            if (!playing && hours >= MAX_HOURS) setHours(0)
            setPlaying(!playing)
          }}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-semibold">{formatDateTime(plan.departure + hours * 3600, tz)}</p>
          <p className="text-xs text-muted-foreground">
            {hours < 0.05 ? 'Departure' : `${hours.toFixed(1)} h after departure`}
            {arrivalHours !== null && hours >= arrivalHours && `, route ${selectedId} has arrived`}
          </p>
        </div>
      </div>
      <Slider.Root
        className="relative flex h-5 w-full touch-none items-center select-none"
        min={0}
        max={MAX_HOURS}
        step={0.25}
        value={[hours]}
        onValueChange={([value]) => {
          setPlaying(false)
          setHours(value)
        }}
        aria-label="Hours after departure"
      >
        <Slider.Track className="relative h-1.5 grow rounded-full bg-muted">
          <Slider.Range className="absolute h-full rounded-full bg-primary" />
          {arrivalHours !== null && arrivalHours <= MAX_HOURS && (
            <span
              className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2 bg-ink"
              style={{ left: `${(arrivalHours / MAX_HOURS) * 100}%` }}
              title={`Route ${selectedId} arrives`}
            />
          )}
        </Slider.Track>
        <Slider.Thumb className="block size-4 rounded-full border-2 border-primary bg-background shadow" aria-label="Hours after departure" />
      </Slider.Root>
      <div className="relative mt-1 h-4 text-[10px] text-muted-foreground" aria-hidden>
        {TICKS.map((tick) => (
          <span key={tick} className="absolute -translate-x-1/2" style={{ left: `${(tick / MAX_HOURS) * 100}%` }}>
            {tick === 0 ? '0h' : `+${tick}h`}
          </span>
        ))}
      </div>
    </div>
  )
}
