import { create } from 'zustand'

// Light or dark. Follows the system setting until the user picks one with the toggle; the
// choice is kept in this browser. index.html applies it before first paint (no flash).

export type Theme = 'light' | 'dark'

const STORAGE_KEY = 'spotter-theme'

function storedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null // storage blocked (private mode, sandboxed frame)
  }
}

function systemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function apply(theme: Theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark')
  document.documentElement.style.colorScheme = theme
}

interface ThemeState {
  theme: Theme
  chosen: boolean // picked with the toggle, rather than following the system
  toggle: () => void
}

export const useTheme = create<ThemeState>((set, get) => {
  const stored = typeof window === 'undefined' ? null : storedTheme()
  return {
    theme: stored ?? (typeof window === 'undefined' ? 'light' : systemTheme()),
    chosen: stored !== null,
    toggle: () => {
      const theme: Theme = get().theme === 'dark' ? 'light' : 'dark'
      try {
        window.localStorage.setItem(STORAGE_KEY, theme)
      } catch {
        // still switches for this visit
      }
      apply(theme)
      set({ theme, chosen: true })
    },
  }
})

if (typeof window !== 'undefined') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
    if (useTheme.getState().chosen) return
    const theme: Theme = event.matches ? 'dark' : 'light'
    apply(theme)
    useTheme.setState({ theme })
  })
}
