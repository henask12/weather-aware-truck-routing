import Autocomplete from '@mui/material/Autocomplete'
import { useEffect, useState } from 'react'
import { geocode } from '@/api/client'
import type { Place } from '@/api/types'
import { Field } from '@/components/Field'

interface PlaceInputProps {
  id: string
  label: string
  value: Place | null
  onChange: (place: Place | null) => void
  invalid?: boolean
}

type Status = 'idle' | 'loading' | 'empty' | 'error'

const samePlace = (a: Place, b: Place) => a.lat === b.lat && a.lon === b.lon && a.label === b.label

/** Place search: type 3+ characters, pick a suggestion with the mouse or arrow keys and Enter.
 * Only a picked suggestion counts; leaving the box restores the last pick. */
export function PlaceInput({ id, label, value, onChange, invalid }: PlaceInputProps) {
  const [text, setText] = useState(value?.label ?? '')
  const [results, setResults] = useState<Place[]>([])
  const [status, setStatus] = useState<Status>('idle')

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

  // The current pick stays among the options (MUI expects it there) but only shows while
  // the box still holds its name; while typing, the list is the search results.
  const options = value && !results.some((r) => samePlace(r, value)) ? [value, ...results] : results
  const message =
    query.length < 3
      ? 'Type 3 or more characters'
      : status === 'empty'
        ? 'No matching places. Try a city name or a fuller address.'
        : status === 'error'
          ? 'Place search is unavailable right now.'
          : 'Searching…'

  return (
    <Autocomplete
      id={id}
      options={options}
      value={value}
      onChange={(_, place) => onChange(place)}
      inputValue={text}
      onInputChange={(_, next) => setText(next)}
      filterOptions={() => (searching ? results : value ? [value] : [])}
      getOptionLabel={(place) => place.label}
      isOptionEqualToValue={samePlace}
      getOptionKey={(place) => `${place.lat},${place.lon},${place.label}`}
      loading={searching && status === 'loading'}
      loadingText="Searching…"
      noOptionsText={message}
      autoHighlight
      forcePopupIcon={false}
      handleHomeEndKeys={false}
      size="small"
      renderInput={(params) => (
        <Field
          {...params}
          id={params.id}
          label={label}
          placeholder="City or address"
          error={invalid}
          slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, spellCheck: false } }}
        />
      )}
    />
  )
}
