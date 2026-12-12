import type { ChatAssistantErrorCode } from '@mina/contracts/modules/chat'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError } from '../../../chat/chat-error-classifier'

/**
 * How far a failure reaches inside a run that fans one task out over many units (shots).
 *
 * - `unit`: the failure is about this unit's own request or reply — a filtered or broken answer,
 *   a provider hiccup that outlived the call's own retries. Its siblings can still succeed, so
 *   only this unit fails.
 * - `run`: every unit would fail the same way (no balance, no access, no such model), or the run
 *   itself is over (cancelled, superseded, out of budget). Continuing would only repeat it.
 *
 * Anything unrecognised is `run`: a failure nobody classified is not known to be local.
 */
export type FailureScope = 'unit' | 'run'

const unitScoped = new Set<ChatAssistantErrorCode>([
  'AI_OUTPUT_FILTERED', 'AI_OUTPUT_EMPTY', 'AI_OUTPUT_INCOMPLETE', 'AI_OUTPUT_INTERRUPTED',
  'AI_PROVIDER_UNAVAILABLE', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_NETWORK', 'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_REQUEST_FAILED', 'AI_PROVIDER_REQUEST_REJECTED', 'AI_CONTEXT_TOO_LARGE',
])

export const failureScope = (error: unknown, input: Pick<GenerateAssistantMessageInput, 'control'>): FailureScope =>
  !input.control?.signal?.aborted && error instanceof ClassifiedChatAssistantError && unitScoped.has(error.classification.code)
    ? 'unit' : 'run'
