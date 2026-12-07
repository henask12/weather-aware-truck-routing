import type { Place } from '@/api/types'

export interface Example {
  name: string
  origin: Place
  destination: Place
  timezone: string
  load_lb: number
}

/** One-click trips for a first look (and for reviewers). */
export const EXAMPLES: Example[] = [
  {
    name: 'Denver to Chicago',
    origin: { lat: 39.7392, lon: -104.9903, label: 'Denver, CO' },
    destination: { lat: 41.8781, lon: -87.6298, label: 'Chicago, IL' },
    timezone: 'America/Denver',
    load_lb: 35_000,
  },
  {
    name: 'Dallas to Atlanta',
    origin: { lat: 32.7767, lon: -96.797, label: 'Dallas, TX' },
    destination: { lat: 33.749, lon: -84.388, label: 'Atlanta, GA' },
    timezone: 'America/Chicago',
    load_lb: 45_000,
  },
  {
    name: 'Salt Lake City to Denver',
    origin: { lat: 40.7608, lon: -111.891, label: 'Salt Lake City, UT' },
    destination: { lat: 39.7392, lon: -104.9903, label: 'Denver, CO' },
    timezone: 'America/Denver',
    load_lb: 20_000,
  },
]
