import { z } from 'zod'
import { MediaObservationSchema, type MediaObservation, type MediaViewingFailure } from '@mina/contracts/modules/production/edit-protocol'
import { parseJsonValue } from '../../../../../lib/ai/json-output'
import { ModelCallError, modelFailureDetails } from '../../../../../lib/ai/model-errors'
import { HttpError } from '../../../../../lib/http/http-error'
import { ClassifiedChatAssistantError } from '../../../../chat/chat-error-classifier'

class ObservationOutputError extends Error {
  constructor(readonly failure: MediaViewingFailure) {
    super(failure.message)
    this.name = 'ObservationOutputError'
  }
}

const invalidObservation = (issues?: string[]): MediaViewingFailure => ({
  code: 'MEDIA_VIEWING_OUTPUT_INVALID', stage: 'validate',
  message: 'The model returned an invalid observation. No picture facts or usable spans were saved for this material.',
  ...(issues?.length ? { issues: issues.slice(0, 12).map(issue => issue.slice(0, 200)) } : {}),
})

/** Transport noise and absent optional text do not invalidate otherwise observed facts. */
export function parseObservation(raw: string): MediaObservation {
  const json = parseJsonValue(raw)
  if (!json.ok) throw new ObservationOutputError(invalidObservation(['$: invalid_json']))
  const parsed = MediaObservationSchema.safeParse(json.value)
  if (!parsed.success) throw new ObservationOutputError(invalidObservation(parsed.error.issues.map(issue => `${issue.path.join('.') || '$'}: ${issue.code}`)))
  return parsed.data
}

/** Raw model replies and provider errors stay in the trace, outside the agent's result envelope. */
export function watchFailure(error: unknown, stage: 'watch' | 'compare' = 'watch'): MediaViewingFailure {
  if (error instanceof ObservationOutputError) return error.failure
  if (stage === 'watch' && error instanceof z.ZodError) return invalidObservation(error.issues.map(issue => `${issue.path.join('.') || '$'}: ${issue.code}`))
  const modelError = error instanceof ClassifiedChatAssistantError || error instanceof ModelCallError
  const code = error instanceof ClassifiedChatAssistantError ? error.classification.code
    : error instanceof ModelCallError || error instanceof HttpError ? error.code
    : stage === 'compare' ? 'MEDIA_VIEWING_COMPARISON_FAILED' : 'MEDIA_VIEWING_FAILED'
  const own = error instanceof HttpError && !modelError ? error.fallbackMessage : undefined
  const cause = !modelError && !own ? causeOf(error) : undefined
  return {
    code, stage: stage === 'watch' && modelError ? 'observe' : stage,
    message: stage === 'compare'
      ? 'The observation was saved, but its comparison with the requested description failed.'
      : modelError ? 'The selected model could not complete this observation.' : own ?? 'The material could not be watched.',
    ...(modelError ? { details: modelFailureDetails(error) } : {}),
    ...(cause ? { cause } : {}),
  }
}

/**
 * What went wrong in the tool's own words, so the caller can act on it (docs/design/agent-plaza/40 §4.3):
 * local paths are taken out, and the text is kept whole up to the field's size; past it, its start and
 * its end stay (a tool's own error, ffmpeg's included, ends its output).
 */
export function causeOf(error: unknown): string | undefined {
  const text = error instanceof Error ? `${error.name && error.name !== 'Error' ? `${error.name}: ` : ''}${error.message}` : typeof error === 'string' ? error : undefined
  const clean = text?.replace(/(?:\/[\w.@-]+){2,}/g, '<path>').replace(/\s+/g, ' ').trim()
  return !clean ? undefined : clean.length <= 4_000 ? clean : `${clean.slice(0, 1_000)} … ${clean.slice(-2_990)}`
}

/**
 * A failure of the connection to the model, where nothing was observed and watching again is harmless.
 * A model that went silent past its time limit is not one: watching again would wait that long again.
 */
export function isNetworkFailure(failure: MediaViewingFailure): boolean {
  return failure.stage === 'observe' && (failure.details?.failureSource === 'network' || /NETWORK|CONNECTION|ECONNRESET|SOCKET/i.test(failure.code))
}
