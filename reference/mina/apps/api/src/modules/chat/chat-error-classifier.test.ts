import { describe, expect, test } from 'bun:test'

import { attributeToConnection, classifyChatAssistantError, toClassification } from './chat-error-classifier'
import { HttpError } from '../../lib/http/http-error'

describe('chat assistant error classifier', () => {
  test('style failures retain actionable messages instead of batch refresh instructions', () => {
    expect(classifyChatAssistantError(new HttpError(422, 'STYLE_SELECTION_INVALID', 'Invalid result'))).toMatchObject({
      code: 'CHAT_OPERATION_FAILED', messageKey: 'chat_error_style_selection_invalid', retryable: false,
      params: { domainCode: 'STYLE_SELECTION_INVALID' },
    })
    for (const code of ['STYLE_SELECTION_STALE', 'STYLE_PROFILE_VERSION_CONFLICT']) {
      expect(classifyChatAssistantError(new HttpError(409, code, 'Stale selection'))).toMatchObject({ messageKey: 'chat_error_style_selection_stale', origin: 'application' })
    }
  })
  test('membership refusals can be retried by hand once resolved, never automatically', () => {
    expect(classifyChatAssistantError(new HttpError(429, 'QUOTA_TOKEN_EXHAUSTED', 'Used up'))).toMatchObject({
      code: 'CHAT_OPERATION_FAILED', messageKey: 'api_error_quota_token_exhausted', retryable: true, automaticRetryable: false,
      params: { domainCode: 'QUOTA_TOKEN_EXHAUSTED' },
    })
    expect(classifyChatAssistantError(new HttpError(402, 'MEMBERSHIP_REQUIRED', 'Required'))).toMatchObject({ retryable: true, automaticRetryable: false })
  })
  test('preserves local episode conflicts instead of reporting a model context error', () => {
    expect(classifyChatAssistantError(new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
      fallbackMessage: 'An episode number in this batch is already owned by another batch.',
      params: { episodeNumber: 13 },
    }))).toMatchObject({
      code: 'EPISODE_NUMBER_TAKEN', origin: 'application', retryable: false,
      params: { domainCode: 'EPISODE_NUMBER_TAKEN', episodeNumber: 13 },
    })
    expect(classifyChatAssistantError({ status: 409, message: 'Request conflict' }).code).not.toBe('AI_CONTEXT_TOO_LARGE')
    expect(classifyChatAssistantError({ status: 400, message: 'Maximum context length exceeded' }).code).toBe('AI_CONTEXT_TOO_LARGE')
  })
  test('classifies nested provider response status codes', () => {
    const classification = classifyChatAssistantError({
      message: 'Provider request failed.',
      response: {
        status: 429,
        statusText: 'Too Many Requests',
      },
    })

    expect(classification).toMatchObject({
      code: 'AI_PROVIDER_RATE_LIMITED',
      messageKey: 'chat_error_ai_provider_rate_limited',
      retryable: true,
    })
    expect(classification.debugMessage).toContain('Too Many Requests')
  })

  test('classifies nested network causes', () => {
    const classification = classifyChatAssistantError({
      message: 'AI stream failed.',
      cause: new Error('connect ENOTFOUND api.example.test'),
    })

    expect(classification).toMatchObject({
      code: 'AI_PROVIDER_NETWORK',
      messageKey: 'chat_error_ai_provider_network',
      retryable: true,
    })
    expect(classification.debugMessage).toContain('ENOTFOUND')
  })

  test('handles cyclic provider errors without leaking raw text into the user message', () => {
    const error: Record<string, unknown> = {
      message: 'SECRET_PROVIDER_FAILURE',
      statusCode: '503',
    }
    error.cause = error

    const classification = classifyChatAssistantError(error)

    expect(classification).toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
      message: 'AI service is temporarily unavailable.',
      messageKey: 'chat_error_ai_provider_unavailable',
      retryable: true,
    })
    expect(classification.message).not.toContain('SECRET_PROVIDER_FAILURE')
    expect(classification.debugMessage).toContain('SECRET_PROVIDER_FAILURE')
  })

  test('an exhausted balance names whose account it is; Mina\'s own refusal keeps its words', () => {
    const exhausted = toClassification('AI_PROVIDER_QUOTA_EXHAUSTED', 'balance not enough', { httpStatus: 402 })
    expect(attributeToConnection(exhausted, 'user')).toMatchObject({
      messageKey: 'chat_error_own_provider_quota_exhausted', params: { httpStatus: 402, credentialSource: 'user' },
    })
    expect(attributeToConnection(exhausted, 'system')).toMatchObject({
      messageKey: 'chat_error_platform_provider_quota_exhausted', params: { credentialSource: 'system' },
    })
    const quota = classifyChatAssistantError(new HttpError(429, 'QUOTA_TOKEN_EXHAUSTED', 'The token allowance for this period is used up.'))
    expect(attributeToConnection(quota, 'user')).toMatchObject({
      messageKey: 'api_error_quota_token_exhausted', params: { domainCode: 'QUOTA_TOKEN_EXHAUSTED', credentialSource: 'user' },
    })
  })
})
