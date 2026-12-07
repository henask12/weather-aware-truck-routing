// Road names as signs show them: I-80 (Interstate), US-20 (US route), CO-9 (state route).

export interface ParsedRoad {
  kind: 'interstate' | 'us' | 'other'
  number: string
  prefix: string
  direction: string
}

export function parseRoad(name: string): ParsedRoad {
  const match = /^(I|US|[A-Z]{2,3})[- ]?(\d+[A-Z]?)\s*([NSEW]{1,2})?$/i.exec(name.trim())
  if (!match) return { kind: 'other', number: name, prefix: '', direction: '' }
  const prefix = match[1].toUpperCase()
  const kind = prefix === 'I' ? 'interstate' : prefix === 'US' ? 'us' : 'other'
  return { kind, number: match[2], prefix, direction: (match[3] ?? '').toUpperCase() }
}
