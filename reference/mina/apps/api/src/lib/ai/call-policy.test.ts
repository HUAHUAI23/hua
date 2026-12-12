import { expect, test } from 'bun:test'
import { STREAM_BEGUN_CHARACTERS, createModelCallControl, defaultModelExecutionLimits, waitForModelRetry } from './call-policy'
import { ModelCallDiagnosticsSchema } from '@mina/contracts/schemas/model-call'
import { withAbort } from '../../modules/chat/run-control'

const limits = { streamTimeoutMs: 300, oneShotTimeoutMs: 200, firstChunkTimeoutMs: 40, idleTimeoutMs: 40 }
const never = () => new Promise<void>(() => {})

test('a stalled provider without its own cancellation support still meets the first-chunk deadline', async () => {
  const control = createModelCallControl({ streaming: true, limits })
  try {
    await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'first_chunk' } })
    expect(ModelCallDiagnosticsSchema.parse(control.diagnostics())).toMatchObject({
      timeoutPhase: 'first_chunk', firstChunkTimeoutMs: 40, idleTimeoutMs: 40,
    })
  }
  finally { control.dispose() }
})

test('sustained activity keeps a stream alive, while silence triggers idle timeout', async () => {
  const control = createModelCallControl({ streaming: true, limits })
  try {
    for (let i = 0; i < 5; i++) { control.activity(); await waitForModelRetry(15) }
    expect(control.signal.aborted).toBe(false)
    await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'idle' } })
    expect(control.diagnostics().lastChunkMs).toBeGreaterThan(40)
    expect(control.diagnostics().timeoutPhase).toBe('idle')
  } finally { control.dispose() }
})

test('a stream that wrote only a few characters keeps the first-chunk wait, then the idle gap once it has begun', async () => {
  const slowStart = { ...limits, firstChunkTimeoutMs: 160, idleTimeoutMs: 40 }
  const stalled = createModelCallControl({ streaming: true, limits: slowStart })
  try {
    stalled.activity({ type: 'text-delta', text: '\n#' })
    await waitForModelRetry(90)
    expect(stalled.signal.aborted).toBe(false)
    expect(stalled.progress().modelWaitLimitMs).toBeGreaterThan(40)
    await expect(withAbort(never(), stalled.signal)).rejects.toMatchObject({ details: { phase: 'first_chunk' } })
    expect(stalled.diagnostics().timeoutPhase).toBe('first_chunk')
  } finally { stalled.dispose() }
  const writing = createModelCallControl({ streaming: true, limits: slowStart })
  try {
    writing.activity({ type: 'text-delta', text: 'x'.repeat(STREAM_BEGUN_CHARACTERS) })
    expect(writing.progress().modelWaitLimitMs).toBe(40)
    await expect(withAbort(never(), writing.signal)).rejects.toMatchObject({ details: { phase: 'idle' } })
    expect(writing.diagnostics().lastChunkMs).toBeLessThan(40)
  } finally { writing.dispose() }
})

test('a one-shot call shows no progress, so it is held to its total and never to the first-chunk wait', async () => {
  const control = createModelCallControl({ streaming: false, limits: { ...limits, oneShotTimeoutMs: 80 } })
  try {
    await waitForModelRetry(50)
    expect(control.signal.aborted).toBe(false)
    await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'total' } })
    expect(control.totalMs).toBe(80)
    expect(control.diagnostics().timeoutPhase).toBe('total')
  } finally { control.dispose() }
})

test('a caller deadline wins over the limits and over active streaming', async () => {
  const control = createModelCallControl({ streaming: true, limits, deadlineAt: Date.now() + 25 })
  const activity = setInterval(() => control.activity(), 5)
  try { await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ details: { phase: 'total' } }) }
  finally { clearInterval(activity); control.dispose() }
})

test('defaults give a slow model room, and backoff cancellation is immediate', async () => {
  // Reasoning models and buffering relays start late; a stream that keeps writing runs for up to an hour.
  expect(defaultModelExecutionLimits()).toEqual({ firstChunkTimeoutMs: 600_000, idleTimeoutMs: 300_000, streamTimeoutMs: 3_600_000, oneShotTimeoutMs: 600_000 })
  const control = createModelCallControl({ streaming: true })
  expect(control.totalMs).toBe(3_600_000)
  control.dispose()
  const controller = new AbortController(), error = new Error('cancelled during backoff')
  const delay = waitForModelRetry(10_000, controller.signal)
  controller.abort(error)
  await expect(delay).rejects.toBe(error)
})

test('an upstream abort is never mislabeled as a local timeout and late activity cannot revive it', async () => {
  const upstream = new AbortController()
  const control = createModelCallControl({ streaming: true, limits, signal: upstream.signal })
  try {
    upstream.abort(new Error('upstream disconnected'))
    control.activity()
    await waitForModelRetry(60)
    expect(control.diagnostics().timeoutPhase).toBeUndefined()
    expect(control.diagnostics().firstChunkMs).toBeUndefined()
  } finally { control.dispose() }
})

test('transport heartbeats, lifecycle events and empty deltas cannot postpone the first generation deadline', async () => {
  const control = createModelCallControl({ streaming: true, limits })
  const heartbeat = setInterval(() => {
    control.headersReceived(); control.transportActivity()
    control.activity({ type: 'raw', text: 'ping' })
    control.activity({ type: 'reasoning-start' })
    control.activity({ type: 'text-delta', text: '' })
    control.notify()
  }, 5)
  try {
    await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ details: { phase: 'first_chunk', failureSource: 'local_timeout', requestOutcome: 'unknown' } })
    expect(control.diagnostics()).toMatchObject({ progressEvents: 0, reasoningEvents: 0, textEvents: 0 })
    expect(control.diagnostics().transportEvents).toBeGreaterThan(0)
    expect(control.progress().modelState).toBe('waiting')
    expect(control.diagnostics().firstChunkMs).toBeUndefined()
  } finally { clearInterval(heartbeat); control.dispose() }
})

test('reasoning is real progress before text, and reasoning content never enters diagnostic snapshots', async () => {
  const snapshots: unknown[] = []
  const control = createModelCallControl({ streaming: true, limits, onProgress: value => snapshots.push(value) })
  try {
    for (let i = 0; i < 5; i++) {
      control.activity({ type: 'reasoning-delta', text: 'PRIVATE_REASONING' })
      await waitForModelRetry(15)
    }
    expect(control.signal.aborted).toBe(false)
    expect(control.diagnostics()).toMatchObject({ reasoningEvents: 5, textEvents: 0 })
    expect(control.diagnostics().firstTextMs).toBeUndefined()
    control.activity({ type: 'text-delta', text: 'Final answer' })
    expect(control.progress()).toMatchObject({ modelState: 'text', modelTextCharacters: 12 })
    expect(control.diagnostics().firstTextMs).toBeGreaterThan(40)
    expect(JSON.stringify([snapshots, control.diagnostics()])).not.toContain('PRIVATE_REASONING')
    const count = snapshots.length
    control.dispose(); control.activity({ type: 'text-delta', text: 'late' }); control.notify()
    expect(snapshots).toHaveLength(count)
  } finally { control.dispose() }
})

test('transport-only activity cannot keep a previously generating stream alive', async () => {
  const control = createModelCallControl({ streaming: true, limits })
  control.activity({ type: 'text-delta', text: 'partial' })
  const heartbeat = setInterval(() => control.transportActivity(), 5)
  try { await expect(withAbort(never(), control.signal)).rejects.toMatchObject({ details: { phase: 'idle' } }) }
  finally { clearInterval(heartbeat); control.dispose() }
})
