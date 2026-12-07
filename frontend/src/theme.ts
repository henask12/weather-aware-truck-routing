import { createTheme } from '@mui/material/styles'
import type { RiskKey } from '@/api/types'
import { RISK_COLOR, RISK_COLOR_DARK } from '@/lib/risk'

// Highway signage, by day and by night: concrete-grey panels and Interstate blue by day;
// blue-black asphalt and a brighter signal blue by night. The risk palette is the one loud
// colour set; each scheme has its own, tuned to its map.

type RiskPalette = Record<RiskKey | 'unknown', string>

declare module '@mui/material/styles' {
  interface Palette {
    risk: RiskPalette
    concrete: string // sidebar surface
    muted: string // quiet fills: empty strips, note boxes, hovered rows
    ink: string // strongest text and the map's start/end markers
    interstate: string // Interstate shield blue (and the truck markers)
  }
  interface PaletteOptions {
    risk?: RiskPalette
    concrete?: string
    muted?: string
    ink?: string
    interstate?: string
  }
}

/** A colour at `percent` strength over whatever is behind it (works with CSS variables). */
export function tint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`
}

/** Panels floating over the map: nearly opaque with a soft shadow. No backdrop blur: behind
 * 95% opacity it barely shows, and it costs a repaint of the area on every map frame. */
export const floating = {
  bgcolor: 'color-mix(in srgb, var(--mui-palette-background-paper) 95%, transparent)',
  boxShadow: '0 6px 20px rgb(12 16 22 / 0.18)',
} as const

export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'class' },
  colorSchemes: {
    light: {
      palette: {
        primary: { main: '#1f4e9c', contrastText: '#ffffff' },
        background: { default: '#ffffff', paper: '#ffffff' },
        text: { primary: '#1c2430', secondary: '#5b6675' },
        divider: '#d9dee4',
        risk: RISK_COLOR,
        concrete: '#f3f5f7',
        muted: '#eef1f4',
        ink: '#1c2430',
        interstate: '#1f4e9c',
      },
    },
    dark: {
      palette: {
        primary: { main: '#6f9cf2', contrastText: '#0b1424' },
        background: { default: '#161c24', paper: '#1b222c' },
        text: { primary: '#e6eaf0', secondary: '#9aa5b3' },
        divider: '#2b3441',
        error: { main: '#ff6b6b' },
        risk: RISK_COLOR_DARK,
        concrete: '#10151b',
        muted: '#212935',
        ink: '#e6eaf0',
        interstate: '#1f4e9c',
      },
    },
  },
  shape: { borderRadius: 8 },
  typography: {
    fontFamily: '"Overpass Variable", ui-sans-serif, system-ui, sans-serif',
    h1: { fontSize: '1.25rem', fontWeight: 700, lineHeight: 1.3 },
    h2: { fontSize: '1.5rem', fontWeight: 700, lineHeight: 1.25 },
    h3: { fontSize: '0.875rem', fontWeight: 600, lineHeight: 1.4 },
    subtitle1: { fontWeight: 600 },
    button: { textTransform: 'none', fontWeight: 600 },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { fontFeatureSettings: '"tnum" 1' }, // tabular figures: times and miles line up
        '@media (prefers-reduced-motion: reduce)': {
          '*, *::before, *::after': { animationDuration: '0.01ms !important', transitionDuration: '0.01ms !important' },
        },
      },
    },
    MuiButton: { defaultProps: { disableElevation: true } },
    MuiStack: { defaultProps: { useFlexGap: true } }, // gap, so a child's own margins (ml: auto) still work
    MuiToggleButtonGroup: { defaultProps: { size: 'small', color: 'primary' } },
    MuiToggleButton: {
      styleOverrides: {
        // Filled when chosen, like a pressed key: easier to read at a glance than a tint.
        root: ({ theme }) => ({
          fontWeight: 600,
          lineHeight: 1.2,
          '&.Mui-selected, &.Mui-selected:hover': {
            backgroundColor: theme.vars.palette.primary.main,
            color: theme.vars.palette.primary.contrastText,
          },
        }),
      },
    },
    MuiChip: { styleOverrides: { label: { fontWeight: 600 } } },
    MuiAlert: { styleOverrides: { root: { alignItems: 'flex-start' } } },
    MuiTooltip: { defaultProps: { arrow: true } },
  },
})
