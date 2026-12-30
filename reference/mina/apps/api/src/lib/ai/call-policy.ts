import { defaultModelExecutionLimits, type ModelExecutionLimits } from '@mina/contracts/schemas/model-call'
export { defaultModelExecutionLimits, type ModelExecutionLimits } from '@mina/contracts/schemas/model-call'
import { ModelCallError } from './model-errors'
import type { ModelCallProgress } from '@mina/contracts/schemas/model-call'

/**
 * Visible characters a stream writes before it counts as begun. A relay may send a stray
 * newline or a couple of characters at once and then nothing while the model thinks silently;
 * until the answer has really begun, the call keeps the first-chunk wait, not the shorter idle gap.
 */
export const STREAM_BEGUN_CHARACTERS = 32

/**
 * What a call is for, as traces label it. It does not decide how long the call is given: that
 * follows from whether the call streams (see {@link createModelCallControl}).
 */
export type ModelCallKind = 'creative' | 'structured' | 'auxiliary'

/** Network recovery and protocol repair spend from the same logical-call allowance. */
export class ModelCallBudget {
  used = 0
  constructor(readonly maximum = 3) {}
  consume() {
    if (this.used >= this.maximum) throw new ModelCallError('AI_RETRY_BUDGET_EXHAUSTED', { calls: this.used, maximum: this.maximum })
    this.used++
  }
}

/**
 * Own the timers so even a stalled/custom transport settles, and all layers use one cancellation
 * signal. A streaming call is alive while it writes: it must start within the first-chunk wait and
 * never pause longer than the idle gap, and only the stream safety net bounds it as a whole. A
 * one-shot call shows no progress until it answers, so its total is the whole rule. `deadlineAt` is
 * the caller's own: a durable run deadline, or an optional step that falls back when it passes.
 */
export function createModelCallControl(input: {
  streaming: boolean; limits?: ModelExecutionLimits | undefined; signal?: AbortSignal; deadlineAt?: number
  onProgress?: (progress: ModelCallProgress) => void
}) {
  const limits = input.limits ?? defaultModelExecutionLimits()
  const totalMs = Math.max(1, Math.min(input.streaming ? limits.streamTimeoutMs : limits.oneShotTimeoutMs,
    input.deadlineAt !== undefined ? input.deadlineAt - Date.now() : Infinity))
  const controller = new AbortController()
  const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal
  const startedAt = Date.now()
  let firstChunkAt: number | undefined, lastChunkAt: number | undefined
  let firstTextAt: number | undefined, firstReasoningAt: number | undefined, headersAt: number | undefined, lastTransportAt: number | undefined
  let progressEvents = 0, reasoningEvents = 0, textEvents = 0, transportEvents = 0, textCharacters = 0, maxProgressGapMs = 0
  let visibleCharacters = 0, begun = false
  let state: ModelCallProgress['modelState'] = 'waiting'
  let disposed = false, lastPublishedAt = 0, lastPublishedState = ''
  let stoppedAt: number | undefined
  /** The silence allowed after the latest chunk: the idle gap once begun, else what is left of the first-chunk wait. */
  const waitAfter = (at: number) => begun ? limits.idleTimeoutMs : Math.max(limits.idleTimeoutMs, startedAt + limits.firstChunkTimeoutMs - at)
  const progress = (): ModelCallProgress => ({ modelState: state, modelCallStartedAt: startedAt, modelObservedAt: Date.now(),
    ...(lastChunkAt !== undefined ? { modelLastProgressAt: lastChunkAt } : {}),
    modelTextCharacters: textCharacters, modelReasoningEvents: reasoningEvents, modelProgressEvents: progressEvents,
    modelWaitLimitMs: input.streaming ? (lastChunkAt === undefined ? limits.firstChunkTimeoutMs : waitAfter(lastChunkAt)) : totalMs,
    modelDeadlineAt: startedAt + totalMs })
  const notify = () => {
    if (disposed || signal.aborted || !input.onProgress) return
    const now = Date.now()
    if (state === lastPublishedState && now - lastPublishedAt < 1000) return
    lastPublishedAt = now; lastPublishedState = state
    input.onProgress(progress())
  }
  let activityTimer: ReturnType<typeof setTimeout> | undefined
  let timeoutPhase: 'first_chunk' | 'idle' | 'total' | undefined
  const fail = (phase: NonNullable<typeof timeoutPhase>) => {
    if (signal.aborted) return
    timeoutPhase = phase
    controller.abort(new ModelCallError('AI_PROVIDER_TIMEOUT', { phase, elapsedMs: Date.now() - startedAt,
      failureSource: 'local_timeout', requestOutcome: 'unknown' }))
  }
  const timer = setTimeout(() => fail('total'), totalMs)
  if (input.streaming) activityTimer = setTimeout(() => fail('first_chunk'), Math.min(limits.firstChunkTimeoutMs, totalMs))
  // Reporting a wait does not count as upstream progress or refresh either deadline.
  const progressTimer = input.onProgress ? setInterval(notify, 5000) : undefined
  return {
    signal,
    totalMs,
    abort(reason: unknown) { controller.abort(reason) },
    progress,
    notify,
    headersReceived() { if (disposed || signal.aborted) return; headersAt ??= Date.now(); notify() },
    transportActivity() { if (disposed || signal.aborted) return; transportEvents++; lastTransportAt = Date.now() },
    activity(chunk?: { type: string; text?: string; delta?: string }) {
      if (disposed || signal.aborted) return
      const type = chunk?.type ?? 'text-delta'
      const delta = chunk?.text ?? chunk?.delta ?? (chunk ? '' : ' ')
      if ((type === 'text-delta' || type === 'reasoning-delta' || type === 'tool-input-delta') ? !delta.length
        : type !== 'tool-call' && type !== 'tool-result') return
      const now = Date.now()
      maxProgressGapMs = Math.max(maxProgressGapMs, now - (lastChunkAt ?? startedAt))
      progressEvents++
      if (type === 'reasoning-delta') { firstReasoningAt ??= now; reasoningEvents++; state = 'reasoning'; begun = true }
      else if (type === 'text-delta') {
        firstTextAt ??= now; textEvents++; textCharacters += delta.length; state = 'text'
        visibleCharacters += delta.replace(/\s+/g, '').length
        if (visibleCharacters >= STREAM_BEGUN_CHARACTERS) begun = true
      } else { state = 'tool'; begun = true }
      firstChunkAt ??= now
      lastChunkAt = now
      clearTimeout(activityTimer)
      if (input.streaming) {
        const waitMs = waitAfter(now)
        activityTimer = setTimeout(() => fail(begun || waitMs <= limits.idleTimeoutMs ? 'idle' : 'first_chunk'), waitMs)
      }
      notify()
    },
    diagnostics() { return { totalTimeoutMs: totalMs,
      ...(input.streaming ? { firstChunkTimeoutMs: limits.firstChunkTimeoutMs, idleTimeoutMs: limits.idleTimeoutMs } : {}),
      ...(timeoutPhase ? { timeoutPhase } : {}),
      ...(firstChunkAt !== undefined ? { firstChunkMs: firstChunkAt - startedAt } : {}),
      ...(lastChunkAt !== undefined ? { lastChunkMs: lastChunkAt - startedAt } : {}),
      ...(firstChunkAt !== undefined && lastChunkAt !== undefined ? { outputMs: Math.max(0, lastChunkAt - firstChunkAt) } : {}),
      ...(firstTextAt !== undefined ? { firstTextMs: firstTextAt - startedAt } : {}),
      ...(firstReasoningAt !== undefined ? { firstReasoningMs: firstReasoningAt - startedAt } : {}),
      ...(headersAt !== undefined ? { responseHeadersMs: headersAt - startedAt } : {}),
      ...(lastTransportAt !== undefined ? { lastTransportMs: lastTransportAt - startedAt } : {}),
      progressEvents, reasoningEvents, textEvents, transportEvents,
      maxProgressGapMs: Math.max(maxProgressGapMs, (stoppedAt ?? Date.now()) - (lastChunkAt ?? startedAt)) } },
    dispose() { stoppedAt ??= Date.now(); disposed = true; clearTimeout(timer); clearTimeout(activityTimer); clearInterval(progressTimer) },
  }
}

/** An aborted backoff never starts another paid request. */
export function waitForModelRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Operation cancelled.')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, delayMs)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}
