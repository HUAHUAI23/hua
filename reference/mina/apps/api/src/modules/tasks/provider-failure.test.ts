import { expect, test } from 'bun:test'
import { modelFailureDiagnostics } from '../../lib/ai/call-diagnostics'
import { finalModelFailure } from '../../lib/ai/model-errors'
import { classifyChatAssistantError } from '../chat/chat-error-classifier'
import { sanitizedCredentialProviderError } from '../ai-credentials/credential-errors'
import { providerFailureDiagnostics, providerRejectionCode, providerResponseProgress, withRequestTimeout } from './provider-failure'

test.each([
  [402, undefined, 'AI_PROVIDER_QUOTA_EXHAUSTED', 'PROVIDER_QUOTA_EXCEEDED'],
  [503, 'model_not_found', 'AI_MODEL_INVALID', 'PROVIDER_MODEL_UNAVAILABLE'],
  [403, 'insufficient_user_quota', 'AI_PROVIDER_QUOTA_EXHAUSTED', 'PROVIDER_QUOTA_EXCEEDED'],
  [429, 'rate_limit_exceeded', 'AI_PROVIDER_RATE_LIMITED', 'PROVIDER_RATE_LIMITED'],
  [504, undefined, 'AI_PROVIDER_TIMEOUT', 'PROVIDER_TIMEOUT'],
] as const)('task diagnostics share root classification and correlation at HTTP %s %s', (statusCode, providerCode, code, taskCode) => {
  const raw = Object.assign(new Error('PRIVATE message'), { statusCode, providerCode })
  const safe = sanitizedCredentialProviderError(statusCode, raw)
  const expected = modelFailureDiagnostics(raw)
  for (const error of [raw, safe]) {
    const evidence = providerFailureDiagnostics(error)
    expect(evidence).toMatchObject({ normalizedErrorCode: code, classificationVersion: 2,
      errorId: expected.errorId, failureGroup: expected.failureGroup, classificationStatus: 'classified', httpStatus: statusCode })
    expect(JSON.stringify(evidence)).not.toContain('PRIVATE')
    expect(finalModelFailure(error)?.code).toBe(code)
    expect(classifyChatAssistantError(error).code).toBe(code)
  }
  expect(providerRejectionCode(statusCode, providerCode)).toBe(taskCode)
})

test('task observations preserve unknown outcomes without classifying a new refusal or exposing messages', () => {
  const raw = new Error('PRIVATE unknown response')
  const evidence = providerFailureDiagnostics(raw)
  expect(evidence).toMatchObject({ normalizedErrorCode: 'AI_PROVIDER_REQUEST_FAILED', classificationStatus: 'unclassified', classificationVersion: 2 })
  expect(evidence.errorId).toBe(modelFailureDiagnostics(raw).errorId)
  expect(evidence).not.toHaveProperty('requestOutcome', 'rejected')
  expect(JSON.stringify(evidence)).not.toContain('PRIVATE')
  expect(providerRejectionCode(503, 'unique_error')).toBe('PROVIDER_UNAVAILABLE')
})

test('a rebuilt personal-connection failure keeps the expired deadline and how far the answer had got', () => {
  const original = Object.assign(new Error('Credential request timed out.'), {
    code: 'AI_PROVIDER_TIMEOUT', responseProgress: { headersAfterMs: 4_200, bytesReceived: 6 },
  })
  const rebuilt = withRequestTimeout(sanitizedCredentialProviderError(0, original), 900_000, original)

  expect(rebuilt).toMatchObject({ requestTimeoutMs: 900_000, responseProgress: { headersAfterMs: 4_200, bytesReceived: 6 } })
  expect(providerResponseProgress(rebuilt)).toEqual({ headersAfterMs: 4_200, bytesReceived: 6 })
  // Never answered: no time for headers, and malformed figures are not reported.
  expect(providerResponseProgress({ responseProgress: { bytesReceived: 0 } })).toEqual({ bytesReceived: 0 })
  expect(providerResponseProgress({ responseProgress: { bytesReceived: -1, headersAfterMs: 3 } })).toBeUndefined()
  expect(withRequestTimeout(new Error('x'), undefined, original)).not.toHaveProperty('responseProgress')
})
