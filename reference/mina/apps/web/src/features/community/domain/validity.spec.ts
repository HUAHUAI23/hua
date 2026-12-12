import { describe, expect, test } from 'bun:test'

import { validityStanding, validUntil } from './validity'

const uploaded = '2026-10-20T00:00:00.000Z'
const DAY = 86_400_000
const start = Date.parse(uploaded)

describe('how long a community code lasts', () => {
  test('counts days from the upload; a fixed date or no expiry ignore it', () => {
    expect(validUntil({ kind: 'days', days: 7 }, uploaded)).toBe('2026-10-27T00:00:00.000Z')
    expect(validUntil({ kind: 'until', at: '2026-11-01T15:59:00.000Z' }, uploaded)).toBe('2026-11-01T15:59:00.000Z')
    expect(validUntil({ kind: 'forever' }, uploaded)).toBeNull()
    expect(validUntil({ kind: 'days', days: 7 }, null)).toBeNull()
  })

  test('warns in the last two days and reports the end once it passes', () => {
    const week = { kind: 'days', days: 7 } as const
    expect(validityStanding(week, null, start)).toEqual({ state: 'none' })
    expect(validityStanding({ kind: 'forever' }, uploaded, start)).toEqual({ state: 'forever' })
    expect(validityStanding(week, uploaded, start)).toEqual({ state: 'valid', until: '2026-10-27T00:00:00.000Z', daysLeft: 7 })
    expect(validityStanding(week, uploaded, start + 5 * DAY + 1)).toEqual({ state: 'expiring', until: '2026-10-27T00:00:00.000Z', daysLeft: 2 })
    expect(validityStanding(week, uploaded, start + 7 * DAY)).toEqual({ state: 'expired', until: '2026-10-27T00:00:00.000Z' })
  })
})
