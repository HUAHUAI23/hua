import type { ChatMessagePart } from '@mina/contracts/modules/chat'
import { isModelUnavailableFailure } from '@mina/contracts/schemas/model-call'
import { getApiErrorMessageKeyForCode, type MessageParams } from '@mina/i18n'

import type { WebMessages } from '../../../../lib/i18n-messages'
import { isConnectionConfigurationError } from '../../../../lib/connection-configuration-error'
import { formatRemaining } from '../../../growth/domain/quota-format'

type ChatErrorPart = Extract<ChatMessagePart, { type: 'error' }>
type ChatErrorMessageResolver = (messages: WebMessages) => string

export const isChatConnectionConfigurationError = (part: ChatErrorPart): boolean =>
  isConnectionConfigurationError(typeof part.params?.domainCode === 'string' ? part.params.domainCode : part.code)

export const isChatModelUnavailable = (part: ChatErrorPart): boolean =>
  isModelUnavailableFailure(part.code, part.params)
  || isModelUnavailableFailure(String(part.params?.domainCode ?? ''))
  || part.messageKey === 'chat_error_ai_model_invalid'

/** Failures the person's own AI connection answered (or failed to answer): its settings are where they act. */
const OWN_CONNECTION_FAILURES = new Set([
  'AI_PROVIDER_UNAVAILABLE', 'AI_PROVIDER_REQUEST_FAILED', 'AI_PROVIDER_NETWORK', 'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_RATE_LIMITED', 'AI_PROVIDER_AUTH_FAILED', 'AI_PROVIDER_QUOTA_EXHAUSTED', 'AI_PROVIDER_ACCESS_DENIED',
  'AI_PROVIDER_REQUEST_REJECTED', 'AI_OUTPUT_INTERRUPTED', 'AI_OUTPUT_EMPTY',
])

export const isOwnConnectionFailure = (part: ChatErrorPart): boolean =>
  part.params?.credentialSource === 'user' && part.code !== undefined && OWN_CONNECTION_FAILURES.has(part.code)

const chatErrorMessageByKey = {
  chat_error_ai_provider_quota_exhausted: (m) => m.chat_error_ai_provider_quota_exhausted(),
  chat_error_own_provider_quota_exhausted: (m) => m.chat_error_own_provider_quota_exhausted(),
  chat_error_platform_provider_quota_exhausted: (m) => m.chat_error_platform_provider_quota_exhausted(),
  chat_error_ai_provider_access_denied: (m) => m.chat_error_ai_provider_access_denied(),
  chat_error_ai_output_empty: (m) => m.chat_error_ai_output_empty(),
  chat_error_ai_output_incomplete: (m) => m.chat_error_ai_output_incomplete(),
  chat_error_ai_output_limit: (m) => m.chat_error_ai_output_limit(),
  chat_error_ai_output_filtered: (m) => m.chat_error_ai_output_filtered(),
  chat_error_ai_retry_budget_exhausted: (m) => m.chat_error_ai_retry_budget_exhausted(),

  chat_error_style_selection_invalid: (m) => m.chat_error_style_selection_invalid(),
  chat_error_style_selection_stale: (m) => m.chat_error_style_selection_stale(),
  chat_error_episode_number_taken: (m) => m.chat_error_episode_number_taken(),
  chat_error_operation_failed: (m) => m.chat_error_operation_failed(),
  chat_error_run_cancelled: (m) => m.chat_error_run_cancelled(),
  chat_error_run_interrupted: (m) => m.chat_error_run_interrupted(),

  chat_error_ai_not_configured: (m) => m.chat_error_ai_not_configured(),
  chat_error_ai_provider_auth_failed: (m) => m.chat_error_ai_provider_auth_failed(),
  chat_error_ai_provider_rate_limited: (m) => m.chat_error_ai_provider_rate_limited(),
  chat_error_ai_provider_timeout: (m) => m.chat_error_ai_provider_timeout(),
  chat_error_ai_provider_network: (m) => m.chat_error_ai_provider_network(),
  chat_error_ai_provider_unavailable: (m) => m.chat_error_ai_provider_unavailable(),
  chat_error_ai_provider_busy: (m) => m.chat_error_ai_provider_busy(),
  chat_error_ai_model_invalid: (m) => m.chat_error_ai_model_invalid(),
  chat_error_ai_context_too_large: (m) => m.chat_error_ai_context_too_large(),
  chat_error_ai_attachment_read_failed: (m) => m.chat_error_ai_attachment_read_failed(),
  chat_error_ai_response_persist_failed: (m) => m.chat_error_ai_response_persist_failed(),
  chat_error_ai_billing_failed: (m) => m.chat_error_ai_billing_failed(),
  chat_error_knowledge_pricing_missing: (m) => m.chat_error_knowledge_pricing_missing(),
  chat_error_assistant_response_failed: (m) => m.chat_error_assistant_response_failed(),
} satisfies Record<string, ChatErrorMessageResolver>

type KnownChatErrorMessageKey = keyof typeof chatErrorMessageByKey

const isKnownChatErrorMessageKey = (key: string): key is KnownChatErrorMessageKey =>
  key in chatErrorMessageByKey

/** Failures whose parser reasons the person may expand under the message. */
export const chatValidationDetailKeys: readonly string[] = [
  'chat_error_storyboard_validation', 'chat_error_protocol_output_invalid', 'chat_error_protocol_output_unanswered',
]

export const getChatErrorMessage = (part: ChatErrorPart, messages: WebMessages): string => {
  if (part.messageKey === 'chat_error_quality_review_stale') return messages.chat_error_quality_review_stale()
  if (part.messageKey === 'chat_error_video_compilation_validation') return videoCompilationMessage(part, messages)
  if (part.messageKey === 'chat_error_storyboard_validation' || part.messageKey === 'chat_error_node_form_validation') {
    const reason = String(part.params?.reason ?? part.message)
    const detail = part.messageKey === 'chat_error_node_form_validation'
      ? nodeFormValidationMessage(reason, messages)
      : storyboardValidationMessage(reason, messages)
    const attempts = part.params?.repairAttempts
    return typeof attempts === 'number' && Number.isInteger(attempts) && attempts > 0
      ? messages.chat_validation_repair_exhausted({ attempts, reason: detail })
      : detail
  }
  if (part.messageKey === 'chat_error_protocol_output_unanswered') return messages.chat_error_protocol_output_unanswered()
  if (part.messageKey === 'chat_error_protocol_output_invalid') {
    const attempts = part.params?.repairAttempts
    return typeof attempts === 'number' && Number.isInteger(attempts) && attempts > 0
      ? messages.chat_validation_repair_exhausted({ attempts, reason: messages.chat_error_protocol_output_invalid() })
      : messages.chat_error_protocol_output_invalid()
  }
  if (part.params?.domainCode === 'LANGUAGE_MODEL_UNAVAILABLE') return messages.api_error_language_model_unavailable({ model: String(part.params.model ?? '') })
  if (isChatModelUnavailable(part)) return messages.chat_error_ai_model_invalid()
  if (part.params?.domainCode === 'SCRIPT_SOURCE_BODY_MISSING') return messages.api_error_script_source_body_missing()
  if (part.params?.domainCode === 'SCRIPT_SOURCE_BOUNDARIES_AMBIGUOUS') return messages.api_error_script_source_boundaries_ambiguous()
  if (part.params?.domainCode === 'SCRIPT_SOURCE_EPISODE_EMPTY') return messages.api_error_script_source_episode_empty()
  if (part.params?.domainCode === 'SCRIPT_SPLIT_RANGE_EXCEEDED') return messages.api_error_script_split_range_exceeded()
  if (part.params?.domainCode === 'SCRIPT_IMPORT_BATCH_LIMIT') return messages.api_error_script_import_batch_limit()
  if (part.params?.domainCode === 'MEMBERSHIP_REQUIRED') return messages.api_error_membership_required()
  if (part.params?.domainCode === 'QUOTA_TOKEN_EXHAUSTED') return withQuotaReset(messages.api_error_quota_token_exhausted(), part, messages)
  if (part.params?.domainCode === 'QUOTA_IMAGE_EXHAUSTED') return withQuotaReset(messages.api_error_quota_image_exhausted(), part, messages)
  if (part.params?.domainCode === 'QUOTA_VIDEO_EXHAUSTED') return withQuotaReset(messages.api_error_quota_video_exhausted(), part, messages)

  // Previously persisted failures used the generic batch error key.
  if (part.params?.domainCode === 'STYLE_SELECTION_INVALID') return messages.chat_error_style_selection_invalid()
  if (part.params?.domainCode === 'STYLE_SELECTION_STALE' || part.params?.domainCode === 'STYLE_PROFILE_VERSION_CONFLICT') return messages.chat_error_style_selection_stale()
  const domainKey = typeof part.params?.domainCode === 'string' ? getApiErrorMessageKeyForCode(part.params.domainCode) : undefined
  if (domainKey) return (messages[domainKey] as (params?: MessageParams) => string)(part.params)
  const resolver = part.messageKey && isKnownChatErrorMessageKey(part.messageKey)
    ? chatErrorMessageByKey[part.messageKey]
    : undefined
  return resolver ? resolver(messages) : part.message
}

/** A Mina quota refusal says when the window reopens, while that is still ahead. */
function withQuotaReset(message: string, part: ChatErrorPart, m: WebMessages, now = Date.now()): string {
  const resetsAt = part.params?.resetsAt
  return typeof resetsAt === 'string' && Date.parse(resetsAt) > now
    ? `${message} ${m.growth_quota_resets_in({ time: formatRemaining(resetsAt, now, m) })}`
    : message
}

/** One shot the video run could not compile, as the run recorded it. */
export interface VideoShotFailure { shot: number; reason: string; repairAttempts?: number | undefined; unanswered?: boolean | undefined; messageKey?: string | undefined }

/** Why one shot did not compile, in the person's language; `shot` is not repeated here. */
export function videoShotFailureReason(failure: VideoShotFailure, m: WebMessages): string {
  const reason = failure.reason
  if (failure.unanswered === true) return m.chat_video_shot_unanswered({ reason: reason.trim() })
  // A failure of the model call itself reads as it would for a whole reply.
  if (failure.messageKey === 'chat_video_shot_compile_failed') return m.chat_video_shot_compile_failed({ reason: reason.trim() })
  if (failure.messageKey === 'chat_video_shot_canvas_changed') return m.chat_video_shot_canvas_changed()
  if (failure.messageKey && isKnownChatErrorMessageKey(failure.messageKey)) return chatErrorMessageByKey[failure.messageKey](m)
  let detail = reason.includes('shot.population:') ? m.chat_video_population_conflict()
    : /shot\.(?:speaker|dialogue|voice_mode|neighbor_dialogue):/.test(reason) ? m.chat_video_dialogue_conflict()
    : /shot\.(?:dialogue_capacity|duration):/.test(reason) ? storyboardValidationMessage(reason, m)
    : m.chat_video_shot_validation_failed()
  if (Number.isInteger(failure.repairAttempts) && failure.repairAttempts! > 0) detail = m.chat_validation_repair_exhausted({ attempts: failure.repairAttempts!, reason: detail })
  return detail
}

function videoCompilationMessage(part: ChatErrorPart, m: WebMessages): string {
  let failures: unknown
  try { failures = JSON.parse(String(part.params?.failures ?? '[]')) } catch { /* Historical/malformed metadata uses the generic detail. */ }
  const details = Array.isArray(failures) ? failures.slice(0, 200).flatMap(failure => {
    if (!failure || !Number.isInteger(failure.shot) || failure.shot < 1 || typeof failure.reason !== 'string') return []
    return [m.chat_video_shot_failure({ shot: failure.shot, reason: videoShotFailureReason(failure as VideoShotFailure, m) })]
  }).join('\n') : ''
  return m.chat_video_compilation_failed({ details: details || m.chat_video_shot_validation_failed() })
}

function nodeFormValidationMessage(reason: string, m: WebMessages): string {
  if (reason.includes('shot.dialogue_capacity:') || reason.includes('shot.duration:')) return storyboardValidationMessage(reason, m)
  if (reason.includes('revision.opening:') || reason.includes('revision.removed_opening:')) return m.chat_node_form_opening_conflict()
  if (reason.includes('revision.population:')) return m.chat_node_form_population_conflict()
  if (reason.includes('shot.dialogue_preservation:')) return m.chat_node_form_dialogue_conflict()
  return m.chat_node_form_validation_failed()
}

/** Recognize timing details in both current and previously saved run languages. */
function storyboardValidationMessage(reason: string, m: WebMessages): string {
  const capacity = /第 (\d+) 镜[^;\n]*?至少需要 ([\d.]+) 秒，当前只有 ([\d.]+) 秒/.exec(reason)
    ?? /Shot (\d+) needs an estimated minimum ([\d.]+)s[^;\n]*?but has ([\d.]+)s/.exec(reason)
  if (capacity) return m.chat_storyboard_dialogue_capacity({ shot: capacity[1]!, required: capacity[2]!, available: capacity[3]! })
  const duration = /第 (\d+) 镜为 ([\d.]+) 秒，当前模型每次最多 ([\d.]+) 秒/.exec(reason)
    ?? /Shot (\d+) is ([\d.]+)s; this model allows ([\d.]+)s/.exec(reason)
  if (duration) return m.chat_storyboard_duration_limit({ shot: duration[1]!, duration: duration[2]!, maximum: duration[3]! })
  return m.chat_storyboard_validation_failed()
}
