import { describe, expect, test } from 'bun:test'

import {
  AdvanceScriptStageSchema, compactScriptStepRuns,
  ReopenScriptStageSchema, PreviewReopenScriptStageSchema,
} from '../src/modules/screenwriting/run.schemas'
import { UpdateScriptSchema } from '../src/modules/screenwriting/script.schemas'

test('a script method package can only be selected during creation', () => {
  expect(UpdateScriptSchema.safeParse({ title: 'Changed', playbookId: 'another-method' }).success).toBe(false)
})

describe('screenwriting stage action contracts', () => {
  const guard = { requestId: 'request-one', expectedStateRevision: 3, expectedPendingStepRunId: null }
  const reopenGuard = { ...guard, previewFingerprint: 'a'.repeat(64) }
  test('reopens execution without restoring content by default', () => {
    expect(PreviewReopenScriptStageSchema.safeParse({ ...guard, episodeNumber: 7, toStep: 1 }).success).toBe(true)
    expect(ReopenScriptStageSchema.safeParse({ ...guard, episodeNumber: 7, toStep: 1 }).success).toBe(false)
    expect(ReopenScriptStageSchema.parse({ ...reopenGuard, episodeNumber: 7, toStep: 1 }))
      .toEqual({ ...reopenGuard, episodeNumber: 7, toStep: 1 })
  })

  test('requires document identity and version together for historical restore', () => {
    expect(ReopenScriptStageSchema.safeParse({ ...reopenGuard, toStep: 1, toVersion: 3 }).success).toBe(false)
    expect(ReopenScriptStageSchema.safeParse({ ...reopenGuard, documentId: 'script_document_a', toStep: 1 }).success).toBe(false)
    expect(ReopenScriptStageSchema.parse({
      ...reopenGuard, expectedDocumentVersion: 4,
      documentId: 'script_document_a',
      toStep: 1,
      toVersion: 3,
    })).toMatchObject({ documentId: 'script_document_a', toVersion: 3 })
  })

  test('binds checkpoint rollback to one explicit document', () => {
    expect(AdvanceScriptStageSchema.safeParse({
      ...guard, expectedDocumentVersion: 4,
      decision: 'rollback',
      toStep: 1,
      toVersion: 3,
    }).success).toBe(false)
    expect(AdvanceScriptStageSchema.parse({
      ...guard, expectedDocumentVersion: 4,
      decision: 'rollback',
      documentId: 'script_document_a',
      toStep: 1,
      toVersion: 3,
    })).toMatchObject({ documentId: 'script_document_a' })
  })
  test('stage mutations require the displayed state and explicit pending identity', () => {
    expect(AdvanceScriptStageSchema.safeParse({ decision: 'confirm' }).success).toBe(false)
    expect(AdvanceScriptStageSchema.safeParse({ decision: 'confirm', ...guard, expectedPendingStepRunId: undefined }).success).toBe(false)
    expect(AdvanceScriptStageSchema.safeParse({ decision: 'confirm', ...guard }).success).toBe(true)
    expect(ReopenScriptStageSchema.safeParse({ toStep: 1 }).success).toBe(false)
  })
})

test('the compact step list keeps routing only on the newest and running runs', () => {
  const routing = { status: 'completed', decisions: [] }
  const run = (id: string, status: string, extra: object = {}) => ({ id, stage: 1, step: 2, status, violations: [], moduleFingerprints: { M07: 'f' }, ...extra })
  const [newest, running, older, unrouted] = compactScriptStepRuns([
    run('newest', 'succeeded', { routing }), run('running', 'running', { routing }), run('older', 'failed', { routing }), run('unrouted', 'failed'),
  ])
  expect(newest).toMatchObject({ routing, moduleFingerprints: { M07: 'f' } })
  expect(running).toMatchObject({ routing })
  expect(older).toEqual({ id: 'older', stage: 1, step: 2, status: 'failed', violations: [], moduleFingerprints: {}, routingOmitted: true })
  expect(unrouted).toEqual({ id: 'unrouted', stage: 1, step: 2, status: 'failed', violations: [], moduleFingerprints: {} })
})
