import Box from '@mui/material/Box'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListSubheader from '@mui/material/ListSubheader'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { History } from 'lucide-react'
import { useState } from 'react'
import { riskLabel, riskVar } from '@/lib/risk'
import { useRecent, type RecentTrip } from '@/lib/recent'
import { formatDateTime } from '@/lib/time'

const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const

function TripLines({ trip }: { trip: RecentTrip }) {
  return (
    <Box sx={{ minWidth: 0, flex: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, ...ellipsis }}>
        {trip.origin} to {trip.destination}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.25, color: 'text.secondary' }}>
        <Box aria-hidden sx={{ width: 8, height: 8, flexShrink: 0, borderRadius: '50%', bgcolor: riskVar(trip.worst) }} />
        <Typography variant="caption" sx={ellipsis}>
          {formatDateTime(trip.departure, trip.timezone)}, {trip.loadLb.toLocaleString('en-US')} lb, route{' '}
          {trip.recommended} ({riskLabel(trip.worst)})
        </Typography>
      </Box>
    </Box>
  )
}

/** Header button: reopen any recent trip from anywhere in the app. */
export function RecentTripsMenu({ currentId, onOpen }: { currentId: string | null; onOpen: (id: string) => void }) {
  const trips = useRecent((s) => s.trips)
  const clear = useRecent((s) => s.clear)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)

  if (trips.length === 0) return null
  return (
    <>
      <Tooltip title="Recent trips">
        <IconButton
          aria-label="Recent trips"
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor)}
          onClick={(event) => setAnchor(event.currentTarget)}
        >
          <History size={20} />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: { sx: { width: 'min(22rem, calc(100vw - 2rem))', maxHeight: '70vh' } },
          list: { 'aria-label': 'Recent trips', dense: true, subheader: <ListSubheader>Recent trips in this browser</ListSubheader> },
        }}
      >
        {trips.map((trip) => (
          <MenuItem
            key={trip.id}
            selected={trip.id === currentId}
            onClick={() => {
              close()
              onOpen(trip.id)
            }}
            sx={{ gap: 1, py: 1 }}
          >
            <TripLines trip={trip} />
            {trip.id === currentId && (
              <Typography variant="caption" sx={{ color: 'primary.main', fontWeight: 600 }}>
                Open
              </Typography>
            )}
          </MenuItem>
        ))}
        <Divider />
        <MenuItem
          onClick={() => {
            clear()
            close()
          }}
          sx={{ typography: 'caption', color: 'text.secondary' }}
        >
          Clear this list
        </MenuItem>
      </Menu>
    </>
  )
}

/** On the new-trip screen: the latest trips, one click to reopen. */
export function RecentTripsList({ onOpen }: { onOpen: (id: string) => void }) {
  const trips = useRecent((s) => s.trips)
  if (trips.length === 0) return null
  return (
    <Box component="section" aria-labelledby="recent-heading">
      <Typography id="recent-heading" variant="h3" component="h2" sx={{ color: 'text.secondary', mb: 1 }}>
        Recent trips
      </Typography>
      <Paper variant="outlined">
        <List component="div" disablePadding>
          {trips.slice(0, 5).map((trip, i) => (
            <ListItemButton key={trip.id} divider={i < Math.min(trips.length, 5) - 1} onClick={() => onOpen(trip.id)} sx={{ py: 1 }}>
              <TripLines trip={trip} />
            </ListItemButton>
          ))}
        </List>
      </Paper>
    </Box>
  )
}
