import { MODEL_PROGRESS_STALE_MS, ModelCallProgressSchema } from '@mina/contracts/schemas/model-call'

/** A live worker or a transport heartbeat never advances the last-generation timestamp. */
export function modelCallProgressView(data: unknown, now: number) {
  const parsed = ModelCallProgressSchema.safeParse(data)
  if (!parsed.success) return undefined
  const progress = parsed.data
  const ageMs = Math.max(0, now - (progress.modelLastProgressAt ?? progress.modelCallStartedAt))
  const delayed = progress.modelState !== 'queued' && ageMs >= MODEL_PROGRESS_STALE_MS
  const remainingMs = Math.max(0, Math.min(
    progress.modelWaitLimitMs === undefined ? Infinity : progress.modelWaitLimitMs - ageMs,
    progress.modelDeadlineAt === undefined ? Infinity : progress.modelDeadlineAt - now,
  ))
  return { ...progress, state: delayed && progress.modelLastProgressAt !== undefined ? 'stalled' as const : progress.modelState,
    delayed, ageSeconds: Math.floor(ageMs / 1000),
    ...(Number.isFinite(remainingMs) ? { remainingSeconds: Math.ceil(remainingMs / 1000) } : {}) }
}
