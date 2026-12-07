import IconButton from '@mui/material/IconButton'
import Tooltip from '@mui/material/Tooltip'
import { Moon, Sun } from 'lucide-react'
import { useThemeToggle } from '@/lib/theme'

export function ThemeToggle() {
  const { theme, toggle } = useThemeToggle()
  const label = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`
  return (
    <Tooltip title={label}>
      <IconButton onClick={toggle} aria-label={label}>
        {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
      </IconButton>
    </Tooltip>
  )
}
