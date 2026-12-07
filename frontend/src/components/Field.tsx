import FormControl from '@mui/material/FormControl'
import FormHelperText from '@mui/material/FormHelperText'
import InputLabel, { type InputLabelProps } from '@mui/material/InputLabel'
import OutlinedInput, { type OutlinedInputProps } from '@mui/material/OutlinedInput'
import type { SxProps, Theme } from '@mui/material/styles'
import type { InputHTMLAttributes, ReactNode } from 'react'

// An outlined text field built from the parts TextField uses. TextField also bundles Select
// and the filled and standard inputs (about 7 KB gzipped) whether or not they render; this
// app only uses outlined fields. The props follow TextField's, so Autocomplete's renderInput
// params spread straight in.

interface FieldProps extends Omit<OutlinedInputProps, 'label' | 'slotProps' | 'size' | 'sx' | 'error'> {
  id: string
  label: ReactNode
  helperText?: ReactNode
  error?: boolean
  size?: 'small' | 'medium'
  sx?: SxProps<Theme>
  slotProps?: {
    input?: Partial<OutlinedInputProps>
    htmlInput?: InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>
    inputLabel?: Partial<InputLabelProps>
  }
}

export function Field({
  id,
  label,
  helperText,
  error,
  disabled,
  size = 'small',
  fullWidth = true,
  sx,
  slotProps,
  ...inputProps
}: FieldProps) {
  const helperId = helperText ? `${id}-helper-text` : undefined
  const shrink = slotProps?.inputLabel?.shrink
  return (
    <FormControl variant="outlined" size={size} fullWidth={fullWidth} error={error} disabled={disabled} sx={sx}>
      <InputLabel htmlFor={id} id={`${id}-label`} {...slotProps?.inputLabel}>
        {label}
      </InputLabel>
      <OutlinedInput
        id={id}
        label={label}
        aria-describedby={helperId}
        {...(shrink !== undefined && { notched: shrink })}
        {...inputProps}
        {...slotProps?.input}
        inputProps={slotProps?.htmlInput}
      />
      {helperText && <FormHelperText id={helperId}>{helperText}</FormHelperText>}
    </FormControl>
  )
}
