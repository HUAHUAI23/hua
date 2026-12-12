import { finalModelFailure, ModelCallError } from '../../lib/ai/model-errors'

/** Persist semantic failures consistently across step state, target state and call traces. */
export function scriptFailureCode(error: unknown, fallback = 'SCRIPT_TARGET_FAILED'): string {
  if (error instanceof ModelCallError) return error.code
  if (error instanceof Error) {
    const own = error.message.match(/^(?:SCRIPT|AI)_[A-Z_]+(?=:|$)/)?.[0]
    if (own) return own
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^(?:AI|SCRIPT|QUOTA)_[A-Z_]+$/.test(code)) return code
    if (error.name === 'AbortError' || /interrupt|shutdown|abort/i.test(error.message)) return 'SCRIPT_STEP_INTERRUPTED'
  }
  return finalModelFailure(error)?.code ?? fallback
}
