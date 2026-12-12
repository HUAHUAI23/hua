import { ScriptStageChecksResponseSchema } from '@mina/contracts/modules/screenwriting'

const now = '2026-09-06T00:00:00.000Z'
const settings = { maxAttempts: 3, roundDeadlineMs: 60_000, maxGenerationTokens: 10_000 }
export const toolbarChecks = ScriptStageChecksResponseSchema.parse({
  stageRun: { id: 'run-editor', accountId: 'account', scriptId: 'script-editor', stage: 1, step: 1, status: 'awaiting_checkpoint', attempt: 0,
    stateRevision: 2, pauseReason: 'runtime_error', allowedActions: ['edit', 'revalidate'], updatedAt: now },
  current: null, stale: false,
  config: { id: 'config-editor', accountId: 'account', stageRunId: 'run-editor', parentId: null, revision: 1, fingerprint: 'fixture', reason: 'Initial', createdAt: now,
    snapshot: { schemaVersion: 3, locale: 'en', methodFingerprint: 'fixture' } },
  round: { id: 'round-editor', accountId: 'account', stageRunId: 'run-editor', step: 1, cursorFrom: 0, cursorTo: 0, requestId: 'request-editor', requestHash: 'fixture',
    inputHash: 'fixture', configId: 'config-editor', settings, attemptsUsed: 1, tokensUsed: 0, deadline: now, status: 'paused', lastStepRunId: 'step-editor',
    lastValidationRunId: null, lastGeneration: null, createdAt: now, updatedAt: now },
})
