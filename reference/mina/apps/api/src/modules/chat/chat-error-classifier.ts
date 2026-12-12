import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { ChatAssistantErrorCode } from '@mina/contracts/modules/chat'
import { isMembershipBlockCode } from '@mina/contracts/modules/growth'

import { ObjectStorageReadLimitError } from '../../lib/storage/object-storage'
import { HttpError } from '../../lib/http/http-error'
import { ModelCallError, finalModelFailure, inheritModelFailureEvidence, modelFailureDetails, providerFailureDetails } from '../../lib/ai/model-errors'

export interface ChatAssistantErrorClassification {
  /** Safe application failures must not be relabelled as provider failures. */
  origin?: 'application'
  code: ChatAssistantErrorCode
  debugMessage: string
  message: string
  messageKey: string
  params?: Record<string, string | number | boolean>
  retryable: boolean
  /** A manual retry can remain available after automatic recovery is exhausted. */
  automaticRetryable?: boolean
  retryAfterMs?: number
}

export class ClassifiedChatAssistantError extends Error {
  readonly classification: ChatAssistantErrorClassification

  constructor(classification: ChatAssistantErrorClassification) {
    super(classification.message)
    this.name = 'ClassifiedChatAssistantError'
    this.classification = classification
    inheritModelFailureEvidence(classification, this)
  }
}

const agentBudgetReason = (params?: Record<string, string | number | boolean>): string | undefined =>
  typeof params?.reason === 'string' ? params.reason : undefined

/** The upstream said it was too busy to take the request: nothing was generated, so repeating it is safe. */
const providerDeclined = (params?: Record<string, string | number | boolean>): boolean => params?.requestOutcome === 'rejected'

const defaultMessageForCode = (code: ChatAssistantErrorCode, params?: Record<string, string | number | boolean>): string => {
  switch (code) {
    case 'AI_NOT_CONFIGURED':
      return 'AI service is not configured for this Mina instance.'
    case 'AI_PROVIDER_QUOTA_EXHAUSTED':
      return 'The AI provider quota is exhausted. Update the provider quota or service configuration before retrying.'
    case 'AI_PROVIDER_ACCESS_DENIED':
      return 'The AI provider account cannot use this model. Check account eligibility and model access before retrying.'
    case 'AI_OUTPUT_EMPTY':
      return 'The AI provider returned no content. Saved drafts are unchanged. Please retry.'
    case 'AI_OUTPUT_INCOMPLETE':
      return 'The AI response reached its length limit before finishing. Saved drafts are unchanged. Narrow the request and retry.'
    case 'AI_OUTPUT_INTERRUPTED':
      return 'The AI response broke off before it finished. Saved drafts are unchanged. Please retry.'
    case 'AI_OUTPUT_LIMIT':
      return 'The generated result exceeds the document limit. Reduce the batch size and retry; saved drafts are unchanged.'
    case 'AI_OUTPUT_FILTERED':
      return 'The provider interrupted this response through content filtering. Review the request before retrying.'
    case 'AI_RETRY_BUDGET_EXHAUSTED':
      return 'This generation has reached its retry budget. Saved work is retained. Check the work log before retrying.'
    case 'AI_PROVIDER_AUTH_FAILED':
      return 'AI service authentication failed.'
    case 'AI_PROVIDER_RATE_LIMITED':
      return 'AI service is busy.'
    case 'AI_PROVIDER_TIMEOUT':
      return 'AI response timed out.'
    case 'AI_PROVIDER_NETWORK':
      return 'Network connection to the AI service failed.'
    case 'AI_PROVIDER_UNAVAILABLE':
      return providerDeclined(params)
        ? 'The AI service is busy and did not take this request; nothing was generated. Retry later or use another connection.'
        : 'AI service is temporarily unavailable.'
    case 'AI_MODEL_INVALID':
      return 'The selected AI model is unavailable.'
    case 'AI_CONTEXT_TOO_LARGE':
      return 'The content exceeds the selected model or connection context limit. Check Model capabilities under the connection advanced settings against the provider limits, or shorten the content or choose a larger-context model. For platform connections, contact the administrator.'
    case 'AI_OUTPUT_LIMIT_REJECTED':
      return 'The model rejected the requested output length. Lower the output limit of this connection or choose another model.'
    case 'AI_PROVIDER_REQUEST_REJECTED':
      return 'The AI provider rejected this request. Check the model and settings of this connection.'
    case 'AI_PROVIDER_REQUEST_FAILED':
      return 'The AI provider request failed. Please retry.'
    case 'AI_PROVIDER_ENDPOINT_INVALID':
      return 'The connection address returned a web page instead of the AI API. Check its base URL.'
    case 'AI_ATTACHMENT_READ_FAILED':
      return 'One attachment could not be read.'
    case 'AI_RESPONSE_PERSIST_FAILED':
      return 'The AI response could not be saved.'
    case 'AI_BILLING_FAILED':
      return 'The AI response could not be billed.'
    case 'AGENT_BUDGET_EXCEEDED':
      switch (agentBudgetReason(params)) {
        case 'objective_call_limit': return 'The task reached its model-call safety limit. The current work is saved; continue the task to start another segment.'
        case 'objective_time_limit': return 'The task reached its wall-clock safety limit. The current work is saved; continue the task from its durable state.'
        case 'credit_budget': return 'The task credit budget has no available credits for another model step.'
        default: return 'The task reached a model execution safety limit. The current work is saved.'
      }
    case 'AGENT_BUDGET_UNAVAILABLE':
      return 'The task budget could not be priced safely, so no model request was sent.'
    case 'EPISODE_NUMBER_TAKEN':
      return 'This batch overlaps episode numbers reserved by another batch. Review the numbering before continuing.'
    case 'CHAT_OPERATION_FAILED':
      return 'This operation could not be completed. Refresh the current batch and try again.'
    case 'CHAT_RUN_CANCELLED':
      return 'This operation was cancelled. Previously saved work is still available.'
    case 'CHAT_RUN_INTERRUPTED':
      return 'Generation was interrupted and its result could not be confirmed. Check saved work before retrying; another request may incur additional usage.'
    case 'CHAT_ASSISTANT_RESPONSE_FAILED':
      return 'The assistant could not complete this response.'
  }
}

export const chatAssistantMessageKeyForCode = (code: ChatAssistantErrorCode, params?: Record<string, string | number | boolean>): string => {
  switch (code) {
    case 'AI_NOT_CONFIGURED':
      return 'chat_error_ai_not_configured'
    case 'AI_PROVIDER_QUOTA_EXHAUSTED': return 'chat_error_ai_provider_quota_exhausted'
    case 'AI_PROVIDER_ACCESS_DENIED': return 'chat_error_ai_provider_access_denied'
    case 'AI_OUTPUT_EMPTY': return 'chat_error_ai_output_empty'
    case 'AI_OUTPUT_INCOMPLETE': return 'chat_error_ai_output_incomplete'
    case 'AI_OUTPUT_INTERRUPTED': return 'chat_error_ai_output_interrupted'
    case 'AI_OUTPUT_LIMIT': return 'chat_error_ai_output_limit'
    case 'AI_OUTPUT_FILTERED': return 'chat_error_ai_output_filtered'
    case 'AI_RETRY_BUDGET_EXHAUSTED': return 'chat_error_ai_retry_budget_exhausted'
    case 'AI_PROVIDER_AUTH_FAILED':
      return 'chat_error_ai_provider_auth_failed'
    case 'AI_PROVIDER_RATE_LIMITED':
      return 'chat_error_ai_provider_rate_limited'
    case 'AI_PROVIDER_TIMEOUT':
      return 'chat_error_ai_provider_timeout'
    case 'AI_PROVIDER_NETWORK':
      return 'chat_error_ai_provider_network'
    case 'AI_PROVIDER_UNAVAILABLE':
      return providerDeclined(params) ? 'chat_error_ai_provider_busy' : 'chat_error_ai_provider_unavailable'
    case 'AI_MODEL_INVALID':
      return 'chat_error_ai_model_invalid'
    case 'AI_CONTEXT_TOO_LARGE':
      return 'chat_error_ai_context_too_large'
    case 'AI_OUTPUT_LIMIT_REJECTED': return 'chat_error_ai_output_limit_rejected'
    case 'AI_PROVIDER_REQUEST_REJECTED': return 'chat_error_ai_provider_request_rejected'
    case 'AI_PROVIDER_REQUEST_FAILED': return 'chat_error_ai_provider_request_failed'
    case 'AI_PROVIDER_ENDPOINT_INVALID': return 'chat_error_ai_provider_endpoint_invalid'
    case 'AI_ATTACHMENT_READ_FAILED':
      return 'chat_error_ai_attachment_read_failed'
    case 'AI_RESPONSE_PERSIST_FAILED':
      return 'chat_error_ai_response_persist_failed'
    case 'AI_BILLING_FAILED':
      return 'chat_error_ai_billing_failed'
    case 'AGENT_BUDGET_EXCEEDED':
      switch (agentBudgetReason(params)) {
        case 'objective_call_limit': return 'chat_error_agent_call_limit'
        case 'objective_time_limit': return 'chat_error_agent_time_limit'
        case 'credit_budget': return 'chat_error_agent_credit_budget_exceeded'
        default: return 'chat_error_agent_budget_exceeded'
      }
    case 'AGENT_BUDGET_UNAVAILABLE': return 'chat_error_agent_budget_unavailable'
    case 'EPISODE_NUMBER_TAKEN':
      return 'chat_error_episode_number_taken'
    case 'CHAT_OPERATION_FAILED':
      return 'chat_error_operation_failed'
    case 'CHAT_RUN_CANCELLED':
      return 'chat_error_run_cancelled'
    case 'CHAT_RUN_INTERRUPTED':
      return 'chat_error_run_interrupted'
    case 'CHAT_ASSISTANT_RESPONSE_FAILED':
      return 'chat_error_assistant_response_failed'
  }
}

const retryableCodes = new Set<ChatAssistantErrorCode>([
  'CHAT_RUN_INTERRUPTED',
  'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_NETWORK',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_ATTACHMENT_READ_FAILED',
  'AI_RESPONSE_PERSIST_FAILED',
  'AI_OUTPUT_EMPTY',
  'AI_OUTPUT_INCOMPLETE',
  'AI_OUTPUT_INTERRUPTED',
  'AI_RETRY_BUDGET_EXHAUSTED',
  'AI_PROVIDER_QUOTA_EXHAUSTED',
  'AI_PROVIDER_ACCESS_DENIED',
  'AI_PROVIDER_REQUEST_FAILED',
])
const manualRetryOnly = new Set<ChatAssistantErrorCode>([
  'CHAT_RUN_INTERRUPTED', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_NETWORK', 'AI_PROVIDER_UNAVAILABLE',
  'AI_OUTPUT_EMPTY', 'AI_OUTPUT_INCOMPLETE', 'AI_OUTPUT_INTERRUPTED', 'AI_RETRY_BUDGET_EXHAUSTED',
  'AI_PROVIDER_QUOTA_EXHAUSTED', 'AI_PROVIDER_ACCESS_DENIED', 'AI_PROVIDER_REQUEST_FAILED',
])

const MAX_ERROR_TRAVERSAL_DEPTH = 4
const NESTED_ERROR_FIELDS = ['cause', 'error', 'response'] as const
const ERROR_MESSAGE_FIELDS = ['message', 'statusText', 'responseBody', 'body', 'detail'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object')

const messageFromError = (error: unknown): string => {
  const messages: string[] = []
  collectErrorMessages(error, messages)
  if (messages.length > 0) {
    return messages.join(' | ')
  }
  if (error instanceof Error) {
    return error.message
  }
  return typeof error === 'string' ? error : 'Unknown assistant response failure.'
}

const collectErrorMessages = (
  error: unknown,
  messages: string[],
  depth = 0,
  seen = new Set<object>(),
): void => {
  if (typeof error === 'string') {
    messages.push(error)
    return
  }
  if (!isRecord(error) || depth > MAX_ERROR_TRAVERSAL_DEPTH || seen.has(error)) {
    return
  }
  seen.add(error)
  for (const field of ERROR_MESSAGE_FIELDS) {
    const value = error[field]
    if (typeof value === 'string' && value.trim()) {
      messages.push(value)
    }
  }
  for (const field of NESTED_ERROR_FIELDS) {
    collectErrorMessages(error[field], messages, depth + 1, seen)
  }
}

const classifyError = (
  error: unknown,
  fallbackCode: ChatAssistantErrorCode = 'CHAT_ASSISTANT_RESPONSE_FAILED',
): ChatAssistantErrorClassification => {
  if (error instanceof ClassifiedChatAssistantError) {
    return error.classification
  }
  if (error instanceof ModelCallError) {
    return { ...toClassification(error.code, error.message, error.details), origin: 'application' }
  }
  if (error instanceof HttpError) {
    const params = Object.fromEntries(Object.entries(error.params ?? {})
      .filter((entry): entry is [string, string | number | boolean] =>
        ['string', 'number', 'boolean'].includes(typeof entry[1])))
    const sourceErrorKeys: Record<string, string> = {
      LANGUAGE_MODEL_UNAVAILABLE: 'api_error_language_model_unavailable',
      ASSET_SOURCE_BODY_MISSING: 'api_error_asset_source_body_missing',
      SCRIPT_SPLIT_PLAN_STALE: 'api_error_script_split_plan_stale',
      SCRIPT_SPLIT_PLAN_INVALID: 'api_error_script_split_plan_invalid',
      SCRIPT_SOURCE_BODY_MISSING: 'api_error_script_source_body_missing',
      SCRIPT_SOURCE_BOUNDARIES_AMBIGUOUS: 'api_error_script_source_boundaries_ambiguous',
      SCRIPT_SOURCE_EPISODE_EMPTY: 'api_error_script_source_episode_empty',
      SCRIPT_SPLIT_RANGE_EXCEEDED: 'api_error_script_split_range_exceeded',
      SCRIPT_IMPORT_BATCH_LIMIT: 'api_error_script_import_batch_limit',
      QUOTA_IMAGE_EXHAUSTED: 'api_error_quota_image_exhausted',
      QUOTA_VIDEO_EXHAUSTED: 'api_error_quota_video_exhausted',
      QUOTA_TOKEN_EXHAUSTED: 'api_error_quota_token_exhausted',
      MEMBERSHIP_REQUIRED: 'api_error_membership_required',
    }
    const sourceError = sourceErrorKeys[error.code] ? { messageKey: sourceErrorKeys[error.code]!, message: error.message } : undefined
    const styleError = error.code === 'STYLE_SELECTION_INVALID'
      ? { messageKey: 'chat_error_style_selection_invalid', message: 'The style assistant returned an invalid result. Your current style is unchanged. Please try again.' }
      : error.code === 'STYLE_SELECTION_STALE' || error.code === 'STYLE_PROFILE_VERSION_CONFLICT'
      ? { messageKey: 'chat_error_style_selection_stale', message: 'The style text changed. Select the current passage and try again.' }
      : undefined
    return {
      ...toClassification(error.code === 'EPISODE_NUMBER_TAKEN' ? 'EPISODE_NUMBER_TAKEN' : 'CHAT_OPERATION_FAILED', error.message, {
        ...params,
        domainCode: error.code,
      }),
      ...styleError,
      ...sourceError,
      // Getting a membership or moving to the platform's AI resolves these; the reply can then be
      // retried by hand. Retrying on its own would only be refused again.
      ...(isMembershipBlockCode(error.code) ? { retryable: true, automaticRetryable: false } : {}),
      origin: 'application',
    }
  }
  if (error instanceof ObjectStorageReadLimitError) {
    return toClassification('AI_ATTACHMENT_READ_FAILED', error.message)
  }

  const message = messageFromError(error)
  const details = providerFailureDetails(error)
  const known = finalModelFailure(error)
  if (known) {
    const classification = toClassification(known.code, message, known.details)
    if (known.details.requestOutcome === 'not_sent') classification.automaticRetryable = true
    if (details.retryAfterMs !== undefined) classification.retryAfterMs = details.retryAfterMs
    return classification
  }
  return toClassification(fallbackCode, message)
}

export const classifyChatAssistantError = (
  error: unknown,
  fallbackCode: ChatAssistantErrorCode = 'CHAT_ASSISTANT_RESPONSE_FAILED',
): ChatAssistantErrorClassification => {
  const classification = classifyError(error, fallbackCode)
  if (error instanceof ClassifiedChatAssistantError) return classification
  inheritModelFailureEvidence(error, classification)
  const details = modelFailureDetails(error)
  classification.params = { ...classification.params,
    errorId: details.errorId!, classificationStatus: details.classificationStatus!, failureGroup: details.failureGroup! }
  return classification
}

/** Failures whose fix belongs to whoever owns the account, said for each owner. */
const connectionMessages: Record<CredentialSource, Partial<Record<ChatAssistantErrorCode, { messageKey: string; message: string }>>> = {
  user: {
    AI_PROVIDER_QUOTA_EXHAUSTED: {
      messageKey: 'chat_error_own_provider_quota_exhausted',
      message: 'Your own AI service account is out of balance or reached its usage limit. This is not a Mina limit. Top up or raise the limit with that service, then try again.',
    },
  },
  system: {
    AI_PROVIDER_QUOTA_EXHAUSTED: {
      messageKey: 'chat_error_platform_provider_quota_exhausted',
      message: 'The platform AI service is temporarily out of quota. Retry later, and contact an administrator if it keeps failing.',
    },
  },
}

/**
 * Says whose account a failure belongs to: the platform's channel, which the person cannot top up,
 * or their own connection, which only they can. Mina's own refusals carry their own codes and keep their words.
 */
export const attributeToConnection = (
  classification: ChatAssistantErrorClassification,
  credentialSource: CredentialSource,
): ChatAssistantErrorClassification => ({
  ...classification,
  ...connectionMessages[credentialSource][classification.code],
  params: { ...classification.params, credentialSource },
})

/**
 * A failure the application itself decided on (a missing context, a node that changed, output it
 * refused). Marked as such, it is never relabelled as the person's own AI connection failing.
 */
export const applicationFailure = (
  code: ChatAssistantErrorCode,
  debugMessage: string,
  params?: Record<string, string | number | boolean>,
): ClassifiedChatAssistantError => new ClassifiedChatAssistantError({ ...toClassification(code, debugMessage, params), origin: 'application' })

export const toClassification = (
  code: ChatAssistantErrorCode,
  debugMessage: string,
  params?: Record<string, string | number | boolean>,
): ChatAssistantErrorClassification => ({
  code,
  debugMessage,
  message: defaultMessageForCode(code, params),
  messageKey: chatAssistantMessageKeyForCode(code, params),
  ...(params ? { params } : {}),
  retryable: retryableCodes.has(code),
  ...(params?.requestOutcome === 'unknown' ? { automaticRetryable: false }
    : manualRetryOnly.has(code) ? { automaticRetryable: params?.requestOutcome === 'not_sent' || (code === 'AI_PROVIDER_UNAVAILABLE' && providerDeclined(params)) } : {}),
})
