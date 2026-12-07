// Time-zone helpers built on Intl (no date library needed).

// Building an Intl.DateTimeFormat costs ~0.25 ms; formatting with one costs ~0.01 ms. The
// slider label and the checkpoint list format many times per second, so reuse formatters.
const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(options)}`
  let found = formatters.get(key)
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', { ...options, timeZone })
    formatters.set(key, found)
  }
  return found
}

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

interface WallClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const WALL_CLOCK: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}
const ZONE_NAME: Intl.DateTimeFormatOptions = { timeZoneName: 'short' }
const ETA: Intl.DateTimeFormatOptions = { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }
const DATE_TIME: Intl.DateTimeFormatOptions = { ...ETA, month: 'short', day: 'numeric' }

/** The wall-clock time in `timeZone` at instant `date`. */
export function wallClock(date: Date, timeZone: string): WallClock {
  const parts = formatter(timeZone, WALL_CLOCK).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "YYYY-MM-DDTHH:MM", the datetime-local input format, for instant `date` in `timeZone`. */
export function localInputValue(date: Date, timeZone: string): string {
  const w = wallClock(date, timeZone)
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`
}

/** "YYYY-MM-DDTHH:MM" for a datetime-local input: the next full hour in `timeZone`. */
export function defaultDepartureLocal(timeZone: string, now: Date = new Date()): string {
  const next = new Date(now.getTime() + 60 * 60 * 1000)
  return `${localInputValue(next, timeZone).slice(0, 13)}:00`
}

/** Short zone name at an instant, e.g. "MST" or "GMT+3". */
export function zoneAbbreviation(unix: number, timeZone: string): string {
  const part = formatter(timeZone, ZONE_NAME)
    .formatToParts(new Date(unix * 1000))
    .find((p) => p.type === 'timeZoneName')
  return part?.value ?? timeZone
}

/** "Tue 8:40 AM MST" */
export function formatEta(unix: number, timeZone: string): string {
  return formatter(timeZone, ETA).format(new Date(unix * 1000))
}

/** "Tue, Dec 8, 6:00 AM MST" */
export function formatDateTime(unix: number, timeZone: string): string {
  return formatter(timeZone, DATE_TIME).format(new Date(unix * 1000))
}
