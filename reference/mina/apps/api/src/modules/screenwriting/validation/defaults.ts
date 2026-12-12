import type { ScriptValidationSettings } from '@mina/contracts/modules/screenwriting'

/**
 * Bound retries, not elapsed time: every model call bounds itself by liveness (first chunk, idle),
 * so a batch takes as long as it writes. The day-long deadline only retires a round nobody resumes.
 * Token usage is accounting, not local admission.
 */
export const defaultScriptValidationSettings: ScriptValidationSettings = {
  maxAttempts: 1, roundDeadlineMs: 86_400_000,
}
