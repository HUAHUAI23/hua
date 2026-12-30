/** Task failures say what the person can do about them: whose account it is, and what to change. */
import { describe, expect, test } from 'bun:test'

import { classifyTaskError, contentRejectionCode, getApiErrorMessageKeyForCode, realPersonRejectionCode, translateApiErrorMessage } from './api-errors'

test('A19: a disabled operation and a missing quote have distinct guidance in both languages', () => {
  const key = getApiErrorMessageKeyForCode('AGENT_EXECUTION_UNAVAILABLE')!
  expect(key).not.toBe(getApiErrorMessageKeyForCode('AGENT_PLAN_REQUIRED'))
  expect(translateApiErrorMessage(key, 'zh-Hans')).toContain('暂时无法提交')
  expect(translateApiErrorMessage(key, 'en')).toContain('temporarily unavailable')
})

describe('authentication error messages', () => {
  test('SMS code failures explain what to check in both supported locales', () => {
    const key = getApiErrorMessageKeyForCode('SMS_CODE_INVALID')!
    expect(translateApiErrorMessage(key, 'zh-Hans')).toContain('最新短信')
    expect(translateApiErrorMessage(key, 'en')).toContain('latest text message')
  })

  test('rate limits explain how long to wait and registration restrictions have localized messages', () => {
    const rateLimitKey = getApiErrorMessageKeyForCode('AUTH_RATE_LIMITED')!
    expect(translateApiErrorMessage(rateLimitKey, 'zh-Hans', { retryAfterSeconds: 60 })).toContain('等待 60 秒')
    expect(translateApiErrorMessage(rateLimitKey, 'en', { retryAfterSeconds: 60 })).toContain('wait 60 seconds')
    expect(translateApiErrorMessage(getApiErrorMessageKeyForCode('REGISTRATION_IP_BLOCKED')!, 'zh-Hans')).toContain('当前网络')
    expect(translateApiErrorMessage(getApiErrorMessageKeyForCode('REGISTRATION_RATE_LIMITED')!, 'en')).toContain('too many sign-up attempts')
  })
})

describe('task error messages', () => {
  test('automatic Agent tasks explain that a budget is required in both supported locales', () => {
    const key = getApiErrorMessageKeyForCode('AGENT_TASK_BUDGET_REQUIRED')!
    expect(key).toBe('api_error_agent_task_budget_required')
    expect(translateApiErrorMessage(key, 'zh-Hans')).toContain('积分预算')
    expect(translateApiErrorMessage(key, 'en')).toContain('credit budget')
  })

  test('a real face in the references asks for real-person mode, not a different prompt', () => {
    expect(realPersonRejectionCode('InputImageSensitiveContentDetected.PrivacyInformation')).toBe('PROVIDER_REAL_PERSON_REJECTED')
    expect(realPersonRejectionCode('InputVideoSensitiveContentDetected.PrivacyInformation')).toBe('PROVIDER_REAL_PERSON_REJECTED')
    expect(realPersonRejectionCode('InputImageSensitiveContentDetected')).toBeUndefined()
    // Raw from an async poll, or already normalized at submission.
    for (const code of ['InputImageSensitiveContentDetected.PrivacyInformation', 'PROVIDER_REAL_PERSON_REJECTED']) {
      expect(classifyTaskError(code, { provider: 'volcengine', source: 'user' }).messageKey).toBe('api_error_provider_real_person_rejected')
    }
    expect(translateApiErrorMessage('api_error_provider_real_person_rejected', 'zh-Hans', { provider: 'Volcengine' })).toContain('真人模式')
    // Other moderation is still moderation.
    expect(contentRejectionCode('OutputImageSensitiveContentDetected')).toBe('PROVIDER_OUTPUT_REJECTED')
  })

  test('an account problem on a platform channel is not the person’s to fix', () => {
    for (const code of ['PROVIDER_QUOTA_EXCEEDED', 'PROVIDER_AUTH_FAILED', 'PROVIDER_MODEL_UNAVAILABLE']) {
      expect(classifyTaskError(code, { provider: 'volcengine', source: 'system' }).messageKey).toBe('api_error_provider_platform_unavailable')
    }
    // Moderation is about the content, whoever pays.
    expect(classifyTaskError('PROVIDER_OUTPUT_REJECTED', { provider: 'volcengine', source: 'system' }).messageKey).toBe('api_error_provider_output_rejected')
  })

  test('a personal key out of balance names the account it belongs to', () => {
    expect(classifyTaskError('PROVIDER_QUOTA_EXCEEDED', { provider: 'volcengine', upstream: 'volcengine', source: 'user' }))
      .toEqual({ messageKey: 'api_error_provider_quota_exceeded_volcengine', params: { provider: 'Volcengine' } })
    // 蘑菇云 is topped up at 蘑菇云, not in Ark's console.
    expect(classifyTaskError('PROVIDER_QUOTA_EXCEEDED', { provider: 'volcengine', upstream: 'mogu', source: 'user' }))
      .toEqual({ messageKey: 'api_error_provider_quota_exceeded', params: { provider: '蘑菇云' } })
    expect(classifyTaskError('PROVIDER_QUOTA_EXCEEDED', { provider: 'openai', upstream: 'openai', source: 'user' }).messageKey).toBe('api_error_provider_quota_exceeded')
    expect(translateApiErrorMessage('api_error_provider_quota_exceeded', 'zh-Hans', { provider: '蘑菇云' })).not.toContain('火山')
  })
})
