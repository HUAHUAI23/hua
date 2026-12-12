import { expect,test } from 'bun:test'
import { canSubmitCheckpoint,submitCheckpointConfirmation } from './checkpoint-confirmation'
import type { ScriptStageRun } from '@mina/contracts/modules/screenwriting'
const run = { id: 'run', accountId: 'a', scriptId: 's', stage: 42, step: 2, status: 'awaiting_checkpoint', attempt: 0, pendingStepRunId: 'draft', stateRevision: 5, allowedActions: ['confirm', 'revalidate'], updatedAt: '2026-09-07T00:00:00.000Z' } satisfies ScriptStageRun
test('confirmation adopts only the same reviewed draft after a stale-version check', async () => {
  let confirmations = 0, checks = 0
  const state = { stageRun: run, stale: true }
  expect(canSubmitCheckpoint(state)).toBe(true)
  expect(await submitCheckpointConfirmation(state, { revalidate: async () => { checks++; return { stageRun: { ...run, stateRevision: 6 }, stale: false } }, confirm: async updated => { expect(updated.stateRevision).toBe(6); confirmations++ } })).toBe(true)
  expect([checks, confirmations]).toEqual([1, 1])
  expect(await submitCheckpointConfirmation(state, { revalidate: async () => ({ stageRun: { ...run, pendingStepRunId: 'different' }, stale: false }), confirm: async () => { confirmations++ } })).toBe(false)
  expect(confirmations).toBe(1)
})
test('missing output and ownership errors cannot be ignored through confirmation', () => {
  expect(canSubmitCheckpoint({ stale: false, stageRun: { ...run, allowedActions: ['edit', 'revalidate'] } })).toBe(false)
  expect(canSubmitCheckpoint({ stale: false, stageRun: { ...run, pendingStepRunId: undefined } })).toBe(false)
})
