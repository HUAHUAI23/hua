import { getApiErrorMessageKeyForCode, type MessageParams } from '@mina/i18n'
import type { WebMessages } from '../../../lib/i18n-messages'
import { isConnectionConfigurationError } from '../../../lib/connection-configuration-error'

/** Immediate requests and persisted task failures share localized, actionable messages. */
export const stageActionErrorText = (error: unknown, m: WebMessages): string => {
  const failure = stageActionFailure(error)
  const code = failure?.code
  if (code === 'STYLE_SELECTION_INVALID') return m.chat_error_style_selection_invalid()
  if (code === 'STYLE_SELECTION_STALE' || code === 'STYLE_PROFILE_VERSION_CONFLICT') return m.chat_error_style_selection_stale()
  if (code === 'AI_PROVIDER_TIMEOUT') return m.chat_error_ai_provider_timeout()
  if (code === 'AI_PROVIDER_NETWORK') return m.chat_error_ai_provider_network()
  if (code === 'AI_CONTEXT_TOO_LARGE') return m.chat_error_ai_context_too_large()
  if (code === 'AI_OUTPUT_LIMIT_REJECTED') return m.chat_error_ai_output_limit_rejected()
  if (code === 'AI_PROVIDER_REQUEST_REJECTED') return m.chat_error_ai_provider_request_rejected()
  if (code === 'AI_PROVIDER_REQUEST_FAILED') return m.chat_error_ai_provider_request_failed()
  if (code === 'AI_PROVIDER_ENDPOINT_INVALID') return m.chat_error_ai_provider_endpoint_invalid()
  if (code === 'CHAT_RUN_CANCELLED') return m.chat_error_run_cancelled()
  if (code === 'CHAT_RUN_INTERRUPTED') return m.chat_error_run_interrupted()
  if (code === 'INSUFFICIENT_CREDITS') {
    return m.series_studio_error_insufficient_credits()
  }
  if (code === 'EPISODE_NUMBER_TAKEN') return m.studio_numbering_conflict()
  if (code === 'SCRIPT_BATCH_ANALYSIS_STALE' || code === 'STORY_DOCUMENT_VERSION_CONFLICT') return m.studio_needs_refresh()
  if (code === 'STUDIO_EPISODES_REQUIRED') return m.studio_blocked_style()
  if (code === 'SCRIPT_BATCH_PREVIOUS_PENDING') return m.studio_pending_numbers()
  if (code === 'AI_NOT_CONFIGURED') {
    return m.series_studio_error_ai_unavailable()
  }
  const key = code ? getApiErrorMessageKeyForCode(code) : undefined
  if (key) return (m[key] as (params?: MessageParams) => string)(failure?.params)
  // Background failures contain diagnostic text, not a localized user message.
  return m.series_studio_error_generic()
}

/** Both immediate HTTP errors and restored task failures use the same recovery destination. */
export const stageActionRecovery = (error: unknown): 'connection' | 'model' | undefined => {
  const code = stageActionFailure(error)?.code
  if (isConnectionConfigurationError(code)) return 'connection'
  if (code === 'AI_MODEL_INVALID' || code === 'LANGUAGE_MODEL_UNAVAILABLE') return 'model'
  return undefined
}

const stageActionFailure = (error: unknown): { code: string; params?: MessageParams } | undefined => {
  const seen = new Set<object>()
  let fallback: { code: string; params?: MessageParams } | undefined
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error)
    const params: MessageParams = {}
    if ('params' in error && error.params && typeof error.params === 'object') {
      for (const [key, value] of Object.entries(error.params)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') params[key] = value
      }
    }
    const code = typeof params.domainCode === 'string' ? params.domainCode
      : 'code' in error && typeof error.code === 'string' ? error.code : undefined
    if (code) {
      const failure = { code, params }
      if (code !== 'CHAT_OPERATION_FAILED' && code !== 'HTTP_ERROR') return failure
      fallback ??= failure
    }
    error = 'cause' in error ? error.cause : undefined
  }
  return fallback
}
