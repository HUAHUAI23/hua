import { expect, test } from 'bun:test'
import type { ScriptRunEvent, ScriptSessionMessage, ScriptStepRun } from '@mina/contracts/modules/screenwriting'
import { createScriptEventProjector, projectScriptEvent, projectScriptMessage, projectScriptStep } from './process-visibility'

test('hidden script calls expose bounded live progress without exposing reasoning or model details', async () => {
  const project = createScriptEventProjector(false, async () => false)
  const output = await project({ ...event, type: 'step.delta', payload: { phase: 'model_progress', stepRunId: 'step',
    modelCallId: 'call', modelState: 'reasoning', modelCallStartedAt: 1000, modelObservedAt: 2000,
    modelLastProgressAt: 1900, modelTextCharacters: 0, modelReasoningEvents: 5, modelProgressEvents: 5,
    reasoning: 'SECRET', modelSecret: 'SECRET', requestSystem: 'SECRET' } })
  expect(output.payload).toMatchObject({ phase: 'model_progress', modelCallId: 'call', modelState: 'reasoning', modelLastProgressAt: 1900 })
  expect(JSON.stringify(output)).not.toContain('SECRET')
})

const event: ScriptRunEvent = { id: 'event', scriptId: 'script', sequence: 1, type: 'step.started', createdAt: '2026-09-08T12:00:00.000Z',
  payload: { stepRunId: 'step', stepTitle: 'Stage title', requestSystem: 'SECRET' } }

test('event projection shares one immutable permission lookup and fails closed for old orphan events', async () => {
  let calls = 0
  const project = createScriptEventProjector(false, async () => { calls++; throw new Error('old step missing') })
  const output = await Promise.all([project(event), project({ ...event, sequence: 2 })])
  expect(calls).toBe(1)
  expect(JSON.stringify(output)).not.toContain('SECRET')
  expect(output[0]?.payload).toEqual({ stepRunId: 'step', stepTitle: 'Stage title', detailsVisible: false })
})

test('admins can view complete historical events even when provenance is unavailable', async () => {
  const project = createScriptEventProjector(true, async () => { throw new Error('must not run') })
  expect((await project(event)).payload.requestSystem).toBe('SECRET')
})

test('replay reset snapshots apply the same prompt permissions and exclude cross-script or nested payloads', async () => {
  const project = createScriptEventProjector(false, async () => false)
  const reset: ScriptRunEvent = { ...event, type: 'stream.reset', payload: { streamEpoch: 'epoch', replayFloor: 1,
    events: [event, { ...event, scriptId: 'another-script' }, { ...event, type: 'stream.reset' }], privateDebug: 'SECRET' } }
  const output = await project(reset)
  expect(output.payload).toMatchObject({ streamEpoch: 'epoch', replayFloor: 1, events: [{ id: event.id, payload: { detailsVisible: false } }] })
  expect(output.payload.events).toHaveLength(1)
  expect(JSON.stringify(output)).not.toContain('SECRET')
})

test('manuscript provenance is visible without disclosing builtin prompts or hidden source fields', async () => {
  const project = createScriptEventProjector(false, async () => false)
  const source = { stage: 1, step: 2, checkpointId: 'checkpoint', documentId: 'manuscript', version: 3, title: 'Confirmed outline', purpose: 'reference' }
  const output = await project({ ...event, payload: { ...event.payload, contextSources: [{ ...source, hiddenPrompt: 'SECRET' }] } })
  expect(output.payload.contextSources).toEqual([source])
  expect(JSON.stringify(output)).not.toContain('SECRET')
})

for (const phase of ['reply_started', 'reply_completed', 'reply_failed']) test(`a hidden step still tells the author the reply ended: ${phase}`, async () => {
  // Without the end phases the conversation keeps saying "preparing the reply" for a reply that failed.
  const project = createScriptEventProjector(false, async () => false)
  const output = await project({ ...event, type: 'step.delta', payload: { phase, stepRunId: 'step', stepTitle: 'Stage title' } })
  expect(output.payload).toEqual({ phase, stepRunId: 'step', stepTitle: 'Stage title', detailsVisible: false })
})

test('users can read their AI reply without exposing private method reports', () => {
  const message: ScriptSessionMessage = { id: 'reply', accountId: 'account', sessionId: 'session', sequence: 1, kind: 'step_report', role: 'agent', createdAt: event.createdAt,
    body: { type: 'step_report', title: 'Step result', status: 'succeeded', moduleKeys: ['SECRET_MODULE'], sections: [
      { id: 'assistant_reply', title: 'Reply', content: 'I kept your ending.' },
      { id: 'internal', title: 'Details', content: 'SECRET_PROTOCOL' },
    ] } }
  const publicReply = projectScriptMessage(message, false)
  expect(publicReply.body).toMatchObject({ moduleKeys: [], sections: [{ id: 'assistant_reply', title: 'Reply', content: 'I kept your ending.' }] })
  expect(JSON.stringify(publicReply)).not.toContain('SECRET')
  expect(projectScriptMessage(message, true)).toBe(message)
})

test('auxiliary failure diagnostics stay restricted and legacy events need no new fields', () => {
  const failure = { errorCode: 'AI_MODEL_INVALID', failurePhase: 'generation', callId: 'reply_step', providerCode: 'model_not_found' }
  for (const phase of ['reply_failed', 'cast_failed']) {
    const detailed = { ...event, type: 'step.delta' as const, payload: { ...event.payload, phase, failure,
      secondaryFailures: [{ ...failure, failurePhase: 'usage' }] } }
    expect(projectScriptEvent(detailed, false).payload).toEqual({ detailsVisible: false, stepRunId: 'step', stepTitle: 'Stage title', phase })
    expect(projectScriptEvent(detailed, true).payload.failure).toEqual(failure)
    expect(projectScriptEvent({ ...detailed, payload: { phase, stepRunId: 'step' } }, false).payload.phase).toBe(phase)
  }
})

test('a hidden step still tells the author what it cost', () => {
  const run = { id: 'step', accountId: 'account', stageRunId: 'stage', stage: 3, step: 6, cursorFrom: 1, cursorTo: 5, attempt: 0, status: 'succeeded',
    startedAt: event.createdAt, finishedAt: event.createdAt, promptSource: 'system', moduleKeys: ['SECRET_MODULE'], moduleFingerprints: { SECRET: 'x' },
    violations: [], modelId: 'SECRET_MODEL', promptTokens: 52_000, completionTokens: 9_800, cachedTokens: 12_000 } as unknown as ScriptStepRun
  const projected = projectScriptStep(run, false)
  expect(projected).toMatchObject({ detailsVisible: false, promptTokens: 52_000, completionTokens: 9_800, cachedTokens: 12_000 })
  expect(JSON.stringify(projected)).not.toContain('SECRET')
})
