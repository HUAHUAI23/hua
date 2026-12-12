import type { ScriptModelUsage } from './model-gateway'

// Preserve error identity (including credential sanitization and HTTP codes).
// Only our gateway can attach trusted usage; arbitrary provider error fields
// never become accounting input, and metadata is not serialized to the client.
const failureUsage = new WeakMap<object, ScriptModelUsage>()
export const withScriptModelFailureUsage = (error: unknown, usage: ScriptModelUsage | undefined): unknown => {
  if (!usage) {
    if ((typeof error === 'object' && error !== null) || typeof error === 'function') failureUsage.delete(error)
    return error
  }
  const failure = (typeof error === 'object' && error !== null) || typeof error === 'function' ? error : new Error(String(error))
  failureUsage.set(failure, { ...usage })
  return failure
}
export const scriptModelFailureUsage = (error: unknown): ScriptModelUsage | undefined =>
  (typeof error === 'object' && error !== null) || typeof error === 'function' ? failureUsage.get(error) : undefined
