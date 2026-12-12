import { expect, test } from 'bun:test'
import { ModelCallError } from '../../lib/ai/model-errors'
import { modelFailureDiagnostics } from '../../lib/ai/call-diagnostics'
import { HttpError } from '../../lib/http/http-error'
import { scriptAuxiliaryFailure } from './auxiliary-failure'

test('auxiliary diagnostics retain classified failures without provider messages or arbitrary detail fields', () => {
  const failure = scriptAuxiliaryFailure(new ModelCallError('AI_OUTPUT_INCOMPLETE', {
    finishReason: 'length', secret: 'PRIVATE RESPONSE', httpStatus: 503, providerCode: 'model_not_found',
  }), 'generation', 'cast_step_1')
  expect(failure).toMatchObject({ errorCode: 'AI_OUTPUT_INCOMPLETE', failurePhase: 'generation', callId: 'cast_step_1',
    finishReason: 'length', httpStatus: 503, providerCode: 'model_not_found' })
  expect(JSON.stringify(failure)).not.toContain('PRIVATE')
  expect(scriptAuxiliaryFailure(new Error('private database detail'), 'persist', 'reply_1'))
    .toMatchObject({ errorCode: 'SCRIPT_AUXILIARY_FAILED', failurePhase: 'persist', callId: 'reply_1', classificationStatus: 'unclassified' })
})

test('auxiliary final failures share classification evidence while local failures keep their domain', () => {
  for (const [error, code] of [
    [{ statusCode: 402 }, 'AI_PROVIDER_QUOTA_EXHAUSTED'],
    [{ statusCode: 422 }, 'AI_PROVIDER_REQUEST_REJECTED'],
    [{ statusCode: 503, providerCode: 'model_not_found' }, 'AI_MODEL_INVALID'],
  ] as const) {
    const failure = scriptAuxiliaryFailure(error, 'generation', 'reply_1'), shared = modelFailureDiagnostics(error)
    expect(failure).toMatchObject({ errorCode: code, errorId: shared.errorId, classificationStatus: shared.classificationStatus,
      failureGroup: shared.failureGroup, classificationVersion: 2, requestOutcome: shared.requestOutcome })
  }
  const local = scriptAuxiliaryFailure(new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', 'Private local detail'), 'prepare', 'reply_1')
  expect(local).toMatchObject({ errorCode: 'SCRIPT_DOCUMENT_NOT_FOUND', classificationStatus: 'classified' })
  expect(local).not.toHaveProperty('requestOutcome')
  expect(JSON.stringify(local)).not.toContain('Private')
})

test('configuration and source preconditions remain recognizable without recording raw messages', () => {
  for (const code of ['SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED', 'SOURCE_CHANGED', 'SOURCE_TOO_LARGE']) {
    expect(scriptAuxiliaryFailure(new Error(code), 'generation', 'reply_1').errorCode).toBe(code)
  }
  expect(scriptAuxiliaryFailure(new ModelCallError('AI_MODEL_INVALID', { providerCode: 'https://private/?key=secret' }), 'generation', 'reply_1'))
    .not.toHaveProperty('providerCode')
})
