import { describe, expect, it } from 'vitest'
import { parseRoad } from './roads'

describe('parseRoad', () => {
  it.each([
    ['I-80 E', { kind: 'interstate', number: '80', prefix: 'I', direction: 'E' }],
    ['I-459 N', { kind: 'interstate', number: '459', prefix: 'I', direction: 'N' }],
    ['US-191 S', { kind: 'us', number: '191', prefix: 'US', direction: 'S' }],
    ['US-40', { kind: 'us', number: '40', prefix: 'US', direction: '' }],
    ['CO-9 N', { kind: 'other', number: '9', prefix: 'CO', direction: 'N' }],
    ['Main Street', { kind: 'other', number: 'Main Street', prefix: '', direction: '' }],
  ])('%s', (name, expected) => {
    expect(parseRoad(name)).toEqual(expected)
  })
})
