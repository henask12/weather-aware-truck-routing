import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import { Pencil, Plus } from 'lucide-react'
import type { PlanInput } from '@/api/types'

interface TripSummaryProps {
  trip: PlanInput
  onEdit: () => void
  onNew: () => void
}

const visuallyHidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' } as const

/** The open plan's trip, compact, so the results start near the top. The markers match the map's. */
export function TripSummary({ trip, onEdit, onNew }: TripSummaryProps) {
  return (
    <Stack component="section" aria-label="Trip" direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Box
        component="ol"
        sx={{ position: 'relative', flex: 1, minWidth: 0, m: 0, p: 0, pt: 0.5, listStyle: 'none', typography: 'body2', fontWeight: 600 }}
      >
        <Box aria-hidden sx={{ position: 'absolute', top: 18, bottom: 14, left: 7, width: 2, bgcolor: 'divider' }} />
        <Stack component="li" direction="row" spacing={1.5} sx={{ position: 'relative', alignItems: 'center' }}>
          <Box
            aria-hidden
            sx={{ width: 16, height: 16, flexShrink: 0, borderRadius: '50%', border: 3, borderColor: 'ink', bgcolor: 'background.default' }}
          />
          <Box component="span" sx={visuallyHidden}>
            From{' '}
          </Box>
          <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {trip.origin.label}
          </Box>
        </Stack>
        <Stack component="li" direction="row" spacing={1.5} sx={{ position: 'relative', alignItems: 'center', mt: 1 }}>
          <Box aria-hidden sx={{ width: 12, height: 12, mx: '2px', flexShrink: 0, borderRadius: '2px', bgcolor: 'ink' }} />
          <Box component="span" sx={visuallyHidden}>
            To{' '}
          </Box>
          <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {trip.destination.label}
          </Box>
        </Stack>
      </Box>
      <Stack spacing={0.75} sx={{ flexShrink: 0 }}>
        <Button variant="outlined" size="small" startIcon={<Pencil size={15} />} onClick={onEdit}>
          Edit trip
        </Button>
        <Button variant="outlined" size="small" startIcon={<Plus size={15} />} onClick={onNew}>
          New trip
        </Button>
      </Stack>
    </Stack>
  )
}
