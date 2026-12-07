import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { Layers, Minimize2 } from 'lucide-react'
import { useId, useState } from 'react'
import type { RiskRules } from '@/api/types'
import { DEFAULT_SCALE_RULES, legendScales, scaleGradient, type HeatLayer, type LegendScale } from '@/lib/heatmap'
import { RISK_LABEL, RISK_LEVELS, riskVar } from '@/lib/risk'
import { useResolvedTheme } from '@/lib/theme'
import { useUi } from '@/state/store'
import { floating } from '@/theme'

// Open by default on wide windows (1100 px and up, where it covers under 40% of the map);
// elsewhere it starts as a small button so the map stays visible.
export const LEGEND_OPEN_QUERY = '(min-width: 1100px)'

const LAYERS: { value: HeatLayer | 'off'; label: string }[] = [
  { value: 'risk', label: 'Risk' },
  { value: 'wind', label: 'Wind' },
  { value: 'precip', label: 'Rain/snow' },
  { value: 'off', label: 'Off' },
]

/** `rules`: the thresholds the plan was scored with, so the scale labels match its levels. */
export function MapLegend({ hasHeatmap, rules }: { hasHeatmap: boolean; rules?: RiskRules }) {
  const layer = useUi((s) => s.heatLayer)
  const setLayer = useUi((s) => s.setHeatLayer)
  const theme = useResolvedTheme()
  const [open, setOpen] = useState(() => window.matchMedia(LEGEND_OPEN_QUERY).matches)
  const panelId = useId()

  if (!open) {
    return (
      <Button
        variant="outlined"
        size="small"
        startIcon={<Layers size={15} />}
        aria-expanded={false}
        aria-controls={panelId}
        onClick={() => setOpen(true)}
        sx={{ ...floating, color: 'text.primary', borderColor: 'divider' }}
      >
        Legend
      </Button>
    )
  }
  return (
    <Paper id={panelId} variant="outlined" sx={{ ...floating, width: 256, p: 1.5, typography: 'caption' }}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mt: -0.5, mb: 0.5 }}>
        <Typography variant="caption" sx={{ fontWeight: 600 }}>
          Risk levels
        </Typography>
        <IconButton size="small" aria-label="Hide legend" aria-expanded aria-controls={panelId} onClick={() => setOpen(false)} sx={{ mr: -0.75 }}>
          <Minimize2 size={15} />
        </IconButton>
      </Stack>
      <Box
        component="ul"
        aria-label="Risk levels"
        sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 1.5, rowGap: 0.5 }}
      >
        {RISK_LEVELS.map((level) => (
          <Swatch key={level} color={riskVar(level)} label={RISK_LABEL[level]} />
        ))}
        <Swatch color={riskVar(null)} label="No forecast" />
      </Box>

      {hasHeatmap && (
        <Box sx={{ borderTop: 1, borderColor: 'divider', mt: 1.5, pt: 1.5 }}>
          <ToggleButtonGroup
            exclusive
            fullWidth
            value={layer}
            onChange={(_, next: HeatLayer | 'off' | null) => next && setLayer(next)}
            aria-label="Weather shading"
            sx={{ '& .MuiToggleButton-root': { py: 0.5, px: 0.5, fontSize: 12 } }}
          >
            {LAYERS.map((option) => (
              <ToggleButton key={option.value} value={option.value}>
                {option.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <Box sx={{ mt: 1, color: 'text.secondary' }}>
            {layer === 'risk' && 'Shading: risk for this load at the slider time, in the route colours.'}
            {layer === 'off' && 'Weather shading hidden.'}
          </Box>
          {(layer === 'wind' || layer === 'precip') && (
            <Stack spacing={1}>
              {legendScales(layer, theme, rules ?? DEFAULT_SCALE_RULES).map((scale) => (
                <ScaleBar key={scale.label} scale={scale} />
              ))}
              <Box sx={{ color: 'text.secondary' }}>At the slider time. Labels mark the Moderate to No Travel limits.</Box>
            </Stack>
          )}
        </Box>
      )}
    </Paper>
  )
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
      <Box aria-hidden sx={{ width: 16, height: 6, borderRadius: 3, bgcolor: color }} />
      {label}
    </Box>
  )
}

/** Gradient bar with the last four stops labelled: the Moderate, High, Severe, No Travel limits. */
function ScaleBar({ scale }: { scale: LegendScale }) {
  const last = scale.stops.length - 1
  return (
    <Box component="figure" sx={{ m: 0 }}>
      <Box component="figcaption" sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
        <Box component="span" sx={{ fontWeight: 600 }}>
          {scale.label}
        </Box>
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {scale.unit}
        </Box>
      </Box>
      <Box
        aria-hidden
        sx={{ height: 8, borderRadius: 4, border: 1, borderColor: 'divider' }}
        style={{ background: scaleGradient(scale.stops) }}
      />
      <Box aria-hidden sx={{ position: 'relative', mt: 0.25, height: 14, fontSize: 10, color: 'text.secondary' }}>
        {scale.stops.slice(2).map(([value], i) => (
          <Box
            component="span"
            key={value}
            sx={{ position: 'absolute', transform: i + 2 === last ? 'translateX(-100%)' : 'translateX(-50%)' }}
            style={{ left: `${((i + 2) / last) * 100}%` }}
          >
            {value}
          </Box>
        ))}
      </Box>
    </Box>
  )
}
