import { createHash } from 'node:crypto'
import { finalModelFailure, modelFailureDetails } from '../../lib/ai/model-errors'
import { failureIdentity } from '../../lib/ai/failure-identity'
import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'

export type ScriptAuxiliaryPhase = 'prepare' | 'generation' | 'usage' | 'persist'
export interface ScriptAuxiliaryFailure {
  errorCode: string
  failurePhase: ScriptAuxiliaryPhase
  callId: string
  errorId?: string
  classificationStatus?: 'classified' | 'unclassified'
  failureGroup?: string
  classificationVersion?: number
  requestOutcome?: 'not_sent' | 'rejected' | 'unknown'
  httpStatus?: number
  providerCode?: string
  finishReason?: string
}

const localCodes = new Set(['SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED', 'SOURCE_CHANGED', 'SOURCE_TOO_LARGE'])
const safeCode = /^[A-Z][A-Z0-9_]{0,79}$/
const safeProviderCode = /^[a-zA-Z][\w.-]{0,63}$/
const finishReasons = new Set(['length', 'stop', 'content-filter', 'missing'])

/** Keep bounded diagnostic codes, never upstream messages, prompts, responses or credentials. */
export function scriptAuxiliaryFailure(error: unknown, failurePhase: ScriptAuxiliaryPhase, callId: string): ScriptAuxiliaryFailure {
  const fallback = { errorCode: 'SCRIPT_AUXILIARY_FAILED', failurePhase, callId }
  try {
    const local = error instanceof Error && localCodes.has(error.message) ? error.message : undefined
    const http = error instanceof HttpError && safeCode.test(error.code) ? error : undefined
    const model = local || http ? undefined : finalModelFailure(error)
    const evidence: ReturnType<typeof modelFailureDetails> = local || http ? { errorId: failureIdentity(error), classificationStatus: 'classified' as const,
      failureGroup: `failure_${createHash('sha256').update(JSON.stringify([local ?? http!.code, failurePhase])).digest('hex').slice(0, 16)}`,
    } : modelFailureDetails(error)
    const details = model?.details
    const httpStatus = details?.httpStatus ?? http?.status
    const providerCode = details?.providerCode
    const finishReason = details?.finishReason
    return {
      ...fallback,
      ...(evidence.errorId ? { errorId: evidence.errorId } : {}),
      ...(evidence.classificationStatus ? { classificationStatus: evidence.classificationStatus } : {}),
      ...(evidence.failureGroup ? { failureGroup: evidence.failureGroup } : {}),
      classificationVersion: 2,
      ...(evidence.requestOutcome ? { requestOutcome: evidence.requestOutcome } : {}),
      errorCode: local ?? http?.code ?? model?.code ?? fallback.errorCode,
      ...(local === 'SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED' ? { failurePhase: 'prepare' as const } : {}),
      ...(typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599 ? { httpStatus } : {}),
      ...(typeof providerCode === 'string' && safeProviderCode.test(providerCode) ? { providerCode } : {}),
      ...(typeof finishReason === 'string' && finishReasons.has(finishReason) ? { finishReason } : {}),
    }
  } catch { return fallback }
}

export function logScriptAuxiliaryFailure(context: { accountId: string; scriptId: string; stepRunId: string; purpose: 'author_reply' | 'character_extract' }, failure: ScriptAuxiliaryFailure): void {
  try { appLogger.warn({ ...context, ...failure }, 'Script auxiliary task failed.') }
  catch { /* Diagnostics must not change an already delivered draft's outcome. */ }
}
