import { useCallback, useSyncExternalStore } from 'react'

// App state that belongs in the address bar (?plan=<id>, ?view=insights): links can be
// shared, reloads keep the page, and Back works. Every hook instance reads the same URL.

const NAVIGATE = 'spotter:navigate'

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange)
  window.addEventListener(NAVIGATE, onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener(NAVIGATE, onChange)
  }
}

export function readSearchParam(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name)
}

/** Sets (or, with null, removes) one query parameter as a new history entry. */
export function writeSearchParam(name: string, value: string | null) {
  const url = new URL(window.location.href)
  if (url.searchParams.get(name) === value) return
  if (value === null) url.searchParams.delete(name)
  else url.searchParams.set(name, value)
  window.history.pushState(null, '', url)
  window.dispatchEvent(new Event(NAVIGATE))
}

export function useSearchParam(name: string): [string | null, (value: string | null) => void] {
  const value = useSyncExternalStore(subscribe, () => readSearchParam(name))
  const set = useCallback((next: string | null) => writeSearchParam(name, next), [name])
  return [value, set]
}
