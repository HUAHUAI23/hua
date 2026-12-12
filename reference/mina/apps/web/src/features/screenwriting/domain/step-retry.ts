import * as uiMessages from '@mina/i18n/messages'
import type { ScriptStageChecksResponse, ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { aiFailureRecovery, isModelUnavailableFailure, type AiFailureDetails, type AiFailureRecovery } from '@mina/contracts/schemas/model-call'
import { isMembershipBlockCode } from '@mina/contracts/modules/growth'
import { type CheckLocale } from './check-presentation'

/** Where the author goes to fix a failure that a retry cannot. */
export type ScriptFailureDestination = 'ai_settings' | 'model_settings' | 'billing' | 'membership'

/** One failed generation, phrased for the author: what happened, what is safe, what to do next. */
export interface ScriptGenerationFailure {
  details?: AiFailureDetails
  kind: AiFailureRecovery
  code: string
  title: string
  cause?: string
  /** "Episodes 1–4 are saved and will be reused." */
  progress: string
  /** Status and the upstream's own error id, for a support conversation; never upstream text. */
  technical?: string
  /** When a rate-limited call may be retried, as epoch milliseconds. */
  retryAt?: number
  destination?: ScriptFailureDestination
}

const displayFailureCode = (code: string | undefined, details?: AiFailureDetails): string | undefined => {
  const stableCode = code?.split(':')[0]
  return stableCode === 'AI_OUTPUT_INCOMPLETE' && details?.finishReason && details.finishReason !== 'length'
    ? 'AI_OUTPUT_INTERRUPTED' : stableCode
}

/** Present stable codes only; raw upstream errors can include private endpoint details. */
export function scriptGenerationRecoveryHint(code: string | undefined, locale: CheckLocale, details?: AiFailureDetails): string | undefined {
  if (isModelUnavailableFailure(code, details)) return uiMessages.script_failure_model_invalid({}, { locale })
  switch (displayFailureCode(code, details)) {
    case 'SCRIPT_STEP_CANCELLED': return uiMessages.chat_error_run_cancelled({}, { locale })
    case 'AI_PROVIDER_TIMEOUT': return details?.phase === 'first_chunk' ? uiMessages.script_failure_timeout_first_chunk({}, { locale })
      : details?.phase === 'idle' ? uiMessages.script_failure_timeout_idle({}, { locale })
        : details?.phase === 'queue' ? uiMessages.script_failure_timeout_queue({}, { locale })
          : details?.phase === 'total' ? uiMessages.script_failure_timeout_total({}, { locale })
            : uiMessages.ui_the_ai_service_timed_out_retry_later_or_generate({}, { locale })
    case 'AI_OUTPUT_LIMIT_REJECTED': return uiMessages.script_failure_output_limit_rejected({}, { locale })
    case 'AI_PROVIDER_REQUEST_REJECTED': return uiMessages.script_failure_request_rejected({}, { locale })
    case 'AI_PROVIDER_REQUEST_FAILED': return uiMessages.script_failure_request_failed({}, { locale })
    case 'AI_PROVIDER_ENDPOINT_INVALID': return uiMessages.script_failure_endpoint_invalid({}, { locale })
    case 'AI_OUTPUT_INTERRUPTED': return uiMessages.script_failure_output_interrupted({}, { locale })
    case 'AI_PROVIDER_NETWORK': return uiMessages.script_failure_network({}, { locale })
    case 'AI_PROVIDER_UNAVAILABLE': return uiMessages.script_failure_unavailable({}, { locale })
    case 'SCRIPT_STEP_INTERRUPTED': return uiMessages.script_failure_interrupted({}, { locale })
    case 'SCRIPT_AI_NOT_CONFIGURED': case 'AI_CREDENTIAL_MISSING': return uiMessages.script_failure_not_configured({}, { locale })
    case 'QUOTA_TOKEN_EXHAUSTED': return uiMessages.script_failure_token_quota({}, { locale })
    case 'MEMBERSHIP_REQUIRED': return uiMessages.script_failure_membership_required({}, { locale })
    case 'AI_RESPONSE_PERSIST_FAILED': return uiMessages.ui_saving_the_generated_result_failed_retry_later_successfully_saved({}, { locale })
    // Whose account ran out decides who can fix it: the author's own connection, or the platform's.
    case 'AI_PROVIDER_QUOTA_EXHAUSTED': return details?.credentialSource === 'user' ? uiMessages.chat_error_own_provider_quota_exhausted({}, { locale })
      : details?.credentialSource === 'system' ? uiMessages.chat_error_platform_provider_quota_exhausted({}, { locale })
        : uiMessages.ui_ai_service_quota_is_exhausted_refill_the_quota_or({}, { locale })
    case 'AI_PROVIDER_ACCESS_DENIED': return uiMessages.ui_this_account_cannot_access_the_model_check_service_access({}, { locale })
    case 'AI_PROVIDER_AUTH_FAILED': case 'AI_CREDENTIAL_INVALID': case 'AI_CREDENTIAL_REVOKED': return uiMessages.ui_the_ai_credential_is_unavailable_update_the_service_connection({}, { locale })
    case 'AI_PROVIDER_RATE_LIMITED': return uiMessages.ui_the_provider_request_or_token_rate_limit_was_reached({}, { locale })
    case 'AI_PROVIDER_TIMEOUT': return uiMessages.ui_the_ai_service_timed_out_retry_later_or_generate({}, { locale })
    case 'AI_CONTEXT_TOO_LARGE': return uiMessages.ui_the_input_exceeds_the_model_context_capacity_select_fewer({}, { locale })
    case 'AI_OUTPUT_INCOMPLETE': return uiMessages.ui_the_model_did_not_return_a_complete_draft_received({}, { locale })
    case 'AI_OUTPUT_LIMIT': return uiMessages.script_failure_character_limit({}, { locale })
    case 'AI_OUTPUT_FILTERED': return uiMessages.ui_the_ai_service_did_not_return_a_usable_draft({}, { locale })
    case 'AI_OUTPUT_EMPTY': return uiMessages.ui_the_model_returned_no_content_retry_later_or_select({}, { locale })
    case 'SCRIPT_EPISODE_OUTPUT_MISMATCH': return uiMessages.ui_the_ai_returned_content_for_another_episode_so_this({}, { locale })
    case 'SCRIPT_GENERATION_BUDGET_EXHAUSTED': return uiMessages.ui_this_round_has_stopped_retry_unfinished_drafts_cumulative_token({}, { locale })
    case 'SCRIPT_STEP_LEASE_LOST': return uiMessages.script_failure_interrupted({}, { locale })
    case 'SCRIPT_GENERATION_ROUND_STALE': return uiMessages.ui_generation_ownership_changed_refresh_and_retry_unfinished_drafts({}, { locale })
    case 'SCRIPT_GENERATION_DEADLINE_EXCEEDED': return uiMessages.ui_this_generation_round_timed_out_retry_unfinished_drafts({}, { locale })
    default: return undefined
  }
}

export const scriptActionScope = (scriptId: string, run: Pick<ScriptStageRun, 'stage' | 'step' | 'cursorFrom' | 'cursorTo'>) =>
  JSON.stringify([scriptId, run.stage, run.step, run.cursorFrom ?? 0, run.cursorTo ?? 0])

export function scriptStepRetry(checks: ScriptStageChecksResponse | undefined, locale: CheckLocale) {
  const run = checks?.stageRun, round = checks?.round
  if (!run || run.status !== 'awaiting_checkpoint' || run.pauseReason !== 'runtime_error'
    || !round || round.id !== run.generationRoundId || round.status !== 'paused' || round.candidate
    || round.step !== run.step || round.cursorFrom !== (run.cursorFrom ?? 0) || round.cursorTo !== (run.cursorTo ?? 0)) return undefined
  const failed = round.targetTasks.find(task => task.status === 'failed')
    ?? round.targetTasks.find(task => task.status === 'running')
  const completed = round.targetTasks.filter(task => task.status === 'complete').length
  const episode = failed?.episodeNumber
  const cause = scriptGenerationRecoveryHint(failed?.errorCode, locale, failed?.errorDetails)
  const failure = scriptGenerationFailure({ code: failed?.errorCode, details: failed?.errorDetails, failedAt: failed?.updatedAt,
    episode, completed, total: round.targetCount, locale })
  return {
    // Control text must never replace the author's original request in the model input.
    note: round.userNotes,
    attachments: round.attachments,
    generationKey: round.generationKey,
    controlNotes: uiMessages.ui_retry_unfinished_drafts_with_the_original_creative_requirements({}, { locale }),
    label: episode ? uiMessages.ui_retry_episode_and_continue({ value1: episode }, { locale })
      : uiMessages.ui_retry_unfinished_drafts({}, { locale }),
    description: [cause, episode ? uiMessages.ui_episode_was_interrupted_episodes_completed_with_unchanged_inputs_retry({ value1: episode, value2: completed, value3: round.targetCount }, { locale })
      : uiMessages.ui_generation_was_interrupted_retry_preserves_the_original_request_and({}, { locale })].filter(Boolean).join(' '),
    failure,
  }
}

const destinationFor = (kind: AiFailureRecovery, code: string): ScriptFailureDestination | undefined =>
  isMembershipBlockCode(code) ? 'membership'
    : code === 'INSUFFICIENT_CREDITS' ? 'billing'
      : code === 'AI_OUTPUT_LIMIT' ? undefined
      : kind === 'fix_connection' || kind === 'billing' || kind === 'reduce_input' || kind === 'output_limit' ? 'ai_settings' : undefined

/** Allowances run out in three places, and the title names which: Mina's membership, Mina's credits, or an AI service account. */
const billingTitle = (code: string, locale: CheckLocale): string =>
  isMembershipBlockCode(code) ? uiMessages.script_failure_title_membership({}, { locale })
    : code === 'AI_PROVIDER_QUOTA_EXHAUSTED' ? uiMessages.script_failure_title_provider_balance({}, { locale })
      : uiMessages.script_failure_title_billing({}, { locale })

/** The failure of one generation as the recovery card shows it. */
export function scriptGenerationFailure(input: { code?: string | undefined; details?: AiFailureDetails | undefined; failedAt?: string | undefined
  episode?: number | undefined; completed: number; total: number; locale: CheckLocale }): ScriptGenerationFailure {
  const { locale } = input
  const code = displayFailureCode(input.code, input.details) ?? 'SCRIPT_STEP_INTERRUPTED'
  const missingModel = isModelUnavailableFailure(code, input.details)
  const kind = missingModel ? 'fix_connection' : aiFailureRecovery(code)
  const title = missingModel ? uiMessages.script_failure_title_model({}, { locale })
    : kind === 'retry'
    ? input.episode ? uiMessages.script_failure_title_episode({ episode: input.episode }, { locale }) : uiMessages.script_failure_title({}, { locale })
    : kind === 'retry_later' ? uiMessages.script_failure_title_busy({}, { locale })
      : kind === 'fix_connection' ? uiMessages.script_failure_title_connection({}, { locale })
        : kind === 'billing' ? billingTitle(code, locale)
          : kind === 'reduce_input' ? uiMessages.script_failure_title_input({}, { locale })
              : kind === 'output_limit' && code === 'AI_OUTPUT_LIMIT' ? uiMessages.script_failure_title_character_limit({}, { locale })
                : kind === 'output_limit' && code === 'AI_OUTPUT_LIMIT_REJECTED' ? uiMessages.script_failure_title_output_rejected({}, { locale })
              : kind === 'output_limit' ? uiMessages.script_failure_title_output({}, { locale })
              : uiMessages.script_failure_title_request({}, { locale })
  const cause = scriptGenerationRecoveryHint(code, locale, input.details)
  const technical = [input.details?.httpStatus ? `HTTP ${input.details.httpStatus}` : '', input.details?.providerCode ?? ''].filter(Boolean).join(' · ')
  const failedAt = input.failedAt ? Date.parse(input.failedAt) : NaN
  const destination = missingModel ? 'model_settings' : destinationFor(kind, code)
  return {
    kind, code, title,
    ...(input.details ? { details: input.details } : {}),
    ...(cause ? { cause } : {}),
    progress: input.completed
      ? uiMessages.script_failure_progress({ completed: input.completed, total: input.total }, { locale })
      : uiMessages.script_failure_progress_none({}, { locale }),
    ...(technical ? { technical } : {}),
    ...(kind === 'retry_later' && input.details?.retryAfterMs !== undefined && Number.isFinite(failedAt) ? { retryAt: failedAt + input.details.retryAfterMs } : {}),
    ...(destination ? { destination } : {}),
  }
}
