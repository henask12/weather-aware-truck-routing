import { useColorScheme } from '@mui/material/styles'

// Light or dark, managed by MUI (theme.ts): it follows the system setting until the toggle
// picks one, keeps that choice in this browser, and sets the class on <html>. The map reads
// the resolved value to pick its basemap and colours.

export type Theme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'spotter-theme'

export function useResolvedTheme(): Theme {
  const { mode, systemMode } = useColorScheme()
  return (mode === 'system' ? systemMode : mode) === 'dark' ? 'dark' : 'light'
}

export function useThemeToggle(): { theme: Theme; toggle: () => void } {
  const { setMode } = useColorScheme()
  const theme = useResolvedTheme()
  return { theme, toggle: () => setMode(theme === 'dark' ? 'light' : 'dark') }
}
