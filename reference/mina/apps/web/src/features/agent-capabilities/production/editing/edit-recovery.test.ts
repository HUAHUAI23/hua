import { describe, expect, test } from 'bun:test'
import { parseEditRecovery } from './edit-recovery'

const edit = { mode: 'free' as const, clips: [], notes: 'local draft' }

describe('edit recovery', () => {
  test('reads the current recovery envelope', () => {
    const parsed = parseEditRecovery(JSON.stringify({ edit, baseVersion: 4, baseHash: 'hash', baseEdit: { mode: 'storyboard', clips: [] } }))
    expect(parsed?.edit).toEqual(edit)
    expect(parsed?.baseVersion).toBe(4)
    expect(parsed?.baseHash).toBe('hash')
  })

  test('upgrades a bare draft written by an older editor', () => {
    expect(parseEditRecovery(JSON.stringify(edit))).toEqual({ edit, baseVersion: 0, baseHash: '', baseEdit: { mode: 'storyboard', clips: [] } })
  })

  test('ignores malformed or unrelated session data', () => {
    expect(parseEditRecovery(null)).toBeNull()
    expect(parseEditRecovery('not json')).toBeNull()
    expect(parseEditRecovery(JSON.stringify({ clips: 'not an array' }))).toBeNull()
  })
})
