import { useEffect, useState, type KeyboardEvent } from 'react'
import { geocode } from '@/api/client'
import type { Place } from '@/api/types'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

interface PlaceInputProps {
  id: string
  label: string
  placeholder: string
  value: Place | null
  onChange: (place: Place | null) => void
  invalid?: boolean
}

type Status = 'idle' | 'loading' | 'empty' | 'error'

/** Accessible combobox: type 3+ characters, pick with the mouse or arrow keys and Enter. */
export function PlaceInput({ id, label, placeholder, value, onChange, invalid }: PlaceInputProps) {
  const [text, setText] = useState(value?.label ?? '')
  const [results, setResults] = useState<Place[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [status, setStatus] = useState<Status>('idle')

  // Follow outside changes (swap, examples, a loaded plan) by adjusting state during render.
  const [shownValue, setShownValue] = useState(value)
  if (value !== shownValue) {
    setShownValue(value)
    setText(value?.label ?? '')
  }

  const query = text.trim()
  const searching = query.length >= 3 && query !== value?.label

  useEffect(() => {
    if (!searching) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setStatus('loading')
      try {
        const found = await geocode(query, controller.signal)
        setResults(found)
        setActive(found.length ? 0 : -1)
        setStatus(found.length ? 'idle' : 'empty')
      } catch (error) {
        if ((error as Error).name !== 'AbortError') setStatus('error')
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, searching])

  function choose(place: Place) {
    onChange(place)
    setResults([])
    setOpen(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!visibleResults.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((i) => (i + 1) % visibleResults.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((i) => (i - 1 + visibleResults.length) % visibleResults.length)
    } else if (event.key === 'Enter' && open && active >= 0) {
      event.preventDefault()
      choose(visibleResults[active])
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  const listId = `${id}-options`
  const visibleResults = searching ? results : []
  const showList = open && visibleResults.length > 0
  return (
    <div className="relative">
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">
        {label}
      </label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${id}-option-${active}` : undefined}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setOpen(true)
          if (value) onChange(null)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-30 mt-1 w-full overflow-hidden rounded-md border border-border bg-background py-1 shadow-lg"
        >
          {visibleResults.map((place, index) => (
            <li
              key={`${place.lat},${place.lon},${place.label}`}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn('cursor-pointer px-3 py-2 text-sm', index === active && 'bg-muted')}
              onMouseDown={(event) => {
                event.preventDefault()
                choose(place)
              }}
              onMouseEnter={() => setActive(index)}
            >
              {place.label}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 min-h-4 text-xs text-muted-foreground" aria-live="polite">
        {searching && status === 'loading' && 'Searching…'}
        {searching && status === 'empty' && 'No matching places. Try a city name or a fuller address.'}
        {searching && status === 'error' && 'Place search is unavailable right now.'}
      </p>
    </div>
  )
}
