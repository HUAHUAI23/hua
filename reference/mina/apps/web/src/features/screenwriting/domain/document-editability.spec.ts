import { expect,test } from 'bun:test'
import { canEditStageDocument } from './document-editability'

test('ready and failed stages allow manual drafts while real workers and transitions hold the lock', () => {
  for (const status of ['running', 'awaiting_checkpoint', 'blocked'] as const) {
    expect(canEditStageDocument({ status, working: false, transitioning: false })).toBe(true)
    expect(canEditStageDocument({ status, working: true, transitioning: false })).toBe(false)
    expect(canEditStageDocument({ status, working: false, transitioning: true })).toBe(false)
  }
  for (const status of ['idle', 'awaiting_gate', 'needs_rebase', 'stage_done'] as const) {
    expect(canEditStageDocument({ status, working: false, transitioning: false })).toBe(true)
  }
})
