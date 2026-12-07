import FormHelperText from '@mui/material/FormHelperText'
import Stack from '@mui/material/Stack'
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs'
import { DatePicker } from '@mui/x-date-pickers/DatePicker'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { TimePicker } from '@mui/x-date-pickers/TimePicker'
import dayjs, { type Dayjs } from 'dayjs'
import { useState } from 'react'
import { localInputValue } from '@/lib/time'

// The departure is a wall-clock time at the origin ("2026-12-07T22:00"), not an instant, so it
// round-trips through dayjs as a naive local value. The window matches the API: from now (at the
// origin) to 5 days ahead, the span the forecast covers with time left for the drive.
// Date and time are two fields so each popup is one column wide and stays over the sidebar.
const MAX_DAYS_AHEAD = 5
const FORMAT = 'YYYY-MM-DDTHH:mm'

interface DeparturePickerProps {
  value: string
  timeZone: string
  helperText: string
  onChange: (value: string) => void
}

export default function DeparturePicker({ value, timeZone, helperText, onChange }: DeparturePickerProps) {
  const [openedAt] = useState(() => new Date()) // read the clock once, not on every render
  const now = dayjs(localInputValue(openedAt, timeZone)).startOf('minute')
  const latest = now.add(MAX_DAYS_AHEAD, 'day')
  const current = value ? dayjs(value) : null
  const sameDayAsNow = current?.isSame(now, 'day')
  const sameDayAsLatest = current?.isSame(latest, 'day')

  const set = (next: Dayjs | null) => {
    if (next?.isValid()) onChange(next.format(FORMAT))
  }
  const popper = { placement: 'bottom-start' as const }

  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <div>
        <Stack direction="row" spacing={1.5}>
          <DatePicker
            label="Departure date"
            value={current}
            // Keep the chosen time of day when the date changes.
            onChange={(day) => set(day && current ? day.hour(current.hour()).minute(current.minute()) : day)}
            minDate={now}
            maxDate={latest}
            format="ddd, MMM D"
            slotProps={{
              textField: { id: 'departure', size: 'small', fullWidth: true, 'aria-describedby': 'departure-help' },
              popper,
            }}
            sx={{ flex: 1.15 }}
          />
          <TimePicker
            label="Time"
            value={current}
            onChange={(time) => set(time && current ? current.hour(time.hour()).minute(time.minute()) : time)}
            minTime={sameDayAsNow ? now : undefined}
            maxTime={sameDayAsLatest ? latest : undefined}
            timeSteps={{ minutes: 15 }}
            slotProps={{
              textField: { id: 'departure-time', size: 'small', fullWidth: true, 'aria-describedby': 'departure-help' },
              popper,
            }}
            sx={{ flex: 1 }}
          />
        </Stack>
        <FormHelperText id="departure-help" sx={{ mx: 1.75 }}>
          {helperText}
        </FormHelperText>
      </div>
    </LocalizationProvider>
  )
}
