import Box from '@mui/material/Box'
import type { RiskKey } from '@/api/types'
import { riskLabel, riskVar } from '@/lib/risk'

/** A risk level as colour plus words, never colour alone. */
export function LevelTag({ level }: { level: RiskKey | null }) {
  return (
    <Box
      component="span"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, typography: 'caption', fontWeight: 600, whiteSpace: 'nowrap' }}
    >
      <Box component="span" aria-hidden sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: riskVar(level) }} />
      {riskLabel(level)}
    </Box>
  )
}
