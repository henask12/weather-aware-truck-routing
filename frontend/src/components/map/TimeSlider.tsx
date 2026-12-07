import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import Slider from '@mui/material/Slider'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { CloudLightning, Pause, Play } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import type { Plan } from '@/api/types'
import { worstMoment } from '@/lib/hazards'
import { riskLabel } from '@/lib/risk'
import { formatDateTime } from '@/lib/time'
import { MAX_HOURS, useUi } from '@/state/store'
import { floating } from '@/theme'

const HOURS_PER_SECOND = 4 // play speed: the 48-hour window in 12 seconds
const MARKS = [0, 6, 12, 18, 24, 30, 36, 42, 48].map((value) => ({ value, label: value === 0 ? '0h' : `+${value}h` }))

// The card re-renders only when play/pause or the route changes; while playing, only the
// readout and the slider (which read the hour themselves) re-render each frame.
export function TimeSlider({ plan }: { plan: Plan }) {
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

  const focusCheckpoint = useUi((s) => s.focusCheckpoint)
  // The storm is the story: one click shows where and when the worst checkpoint is.
  const worst = useMemo(() => worstMoment(plan), [plan])
  const selected = plan.routes.find((r) => r.id === selectedId)
  const arrivalHours = selected ? selected.duration_s / 3600 : null
  const tz = plan.request.timezone

  return (
    <Paper variant="outlined" sx={{ ...floating, px: { xs: 1.5, sm: 2 }, pt: { xs: 1, sm: 1.5 }, pb: 0 }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
        <IconButton
          aria-label={playing ? 'Pause' : 'Play the next 48 hours'}
          onClick={() => {
            if (!playing && useUi.getState().hours >= MAX_HOURS) setHours(0)
            setPlaying(!playing)
          }}
          sx={{
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
            borderRadius: 2,
            '&:hover': { bgcolor: 'primary.dark' },
          }}
        >
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </IconButton>
        <Readout departure={plan.departure} timeZone={tz} arrivalHours={arrivalHours} routeId={selectedId} />
        {worst && worst.hours <= MAX_HOURS && (
          <Button
            size="small"
            variant="outlined"
            onClick={() => {
              setPlaying(false)
              setHours(Math.round(worst.hours * 4) / 4)
              focusCheckpoint({ routeId: worst.routeId, index: worst.checkpoint.index })
            }}
            aria-label="Worst weather"
            title={`Worst weather: route ${worst.routeId}, mile ${Math.round(worst.checkpoint.mile)}, ${riskLabel(worst.checkpoint.level)}`}
            sx={{ ml: 'auto', flexShrink: 0, whiteSpace: 'nowrap', minWidth: 0, gap: 0.75, px: { xs: 1, sm: 1.25 } }}
          >
            <CloudLightning size={15} aria-hidden />
            {/* Icon only on phones, so the time readout beside it isn't cut off. */}
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              Worst weather
            </Box>
          </Button>
        )}
      </Stack>
      <Box sx={{ position: 'relative', mx: 1 }}>
        <HourSlider departure={plan.departure} timeZone={tz} />
        {arrivalHours !== null && arrivalHours <= MAX_HOURS && (
          <Box
            title={`Route ${selectedId} arrives`}
            sx={{
              position: 'absolute',
              top: 9, // centred on the rail (13 px padding + 2 px)
              width: 2,
              height: 12,
              bgcolor: 'ink',
              pointerEvents: 'none',
              transform: 'translateX(-1px)',
            }}
            style={{ left: `${(arrivalHours / MAX_HOURS) * 100}%` }}
          />
        )}
      </Box>
    </Paper>
  )
}

interface ReadoutProps {
  departure: number
  timeZone: string
  arrivalHours: number | null
  routeId: string
}

const readoutText = { lineHeight: 'inherit', display: 'block' } as const

function Readout({ departure, timeZone, arrivalHours, routeId }: ReadoutProps) {
  const hours = useUi((s) => s.hours)
  return (
    <Box sx={{ minWidth: 0, lineHeight: 1.25 }}>
      <Typography variant="body2" noWrap sx={{ ...readoutText, fontWeight: 600 }}>
        {formatDateTime(departure + hours * 3600, timeZone)}
      </Typography>
      <Typography variant="caption" sx={{ ...readoutText, color: 'text.secondary' }}>
        {hours < 0.05 ? 'Departure' : `${hours.toFixed(1)} h after departure`}
        {arrivalHours !== null && hours >= arrivalHours && `, route ${routeId} has arrived`}
      </Typography>
    </Box>
  )
}

const sliderSx = {
  mb: 2.5,
  '& .MuiSlider-markLabel': { fontSize: 10, color: 'text.secondary' },
  '& .MuiSlider-mark': { display: 'none' },
  '& .MuiSlider-thumb': { width: 16, height: 16, transition: 'none' },
  '& .MuiSlider-track': { transition: 'none' },
} as const

function HourSlider({ departure, timeZone }: { departure: number; timeZone: string }) {
  const hours = useUi((s) => s.hours)
  const setHours = useUi((s) => s.setHours)
  const setPlaying = useUi((s) => s.setPlaying)
  return (
    <Slider
      min={0}
      max={MAX_HOURS}
      step={0.25}
      value={hours}
      marks={MARKS}
      onChange={(_, value) => {
        setPlaying(false)
        setHours(value)
      }}
      aria-label="Hours after departure"
      getAriaValueText={(value) => formatDateTime(departure + value * 3600, timeZone)}
      sx={sliderSx}
    />
  )
}
