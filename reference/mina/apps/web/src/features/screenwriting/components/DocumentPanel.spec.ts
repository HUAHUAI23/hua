import { describe, expect, test } from 'bun:test'

import { adoptsIncomingVersion } from './DocumentPanel'

describe('adoptsIncomingVersion', () => {
  const base = { heldVersion: 1, proposalVisible: false, dirty: false, saving: false }

  test('takes in the adopted version that arrives after the draft left the panel', () => {
    // The final step's draft is adopted: the panel first re-reads the empty slot (v1), then v2 lands.
    expect(adoptsIncomingVersion({ ...base, incomingVersion: 2 })).toBe(true)
  })

  test('ignores the version it already holds', () => {
    expect(adoptsIncomingVersion({ ...base, incomingVersion: 1 })).toBe(false)
  })

  test('never replaces unsaved typing or a save in flight', () => {
    expect(adoptsIncomingVersion({ ...base, incomingVersion: 2, dirty: true })).toBe(false)
    expect(adoptsIncomingVersion({ ...base, incomingVersion: 2, saving: true })).toBe(false)
  })

  test('a draft under review keeps showing the draft', () => {
    expect(adoptsIncomingVersion({ ...base, incomingVersion: 2, proposalVisible: true })).toBe(false)
  })
})
