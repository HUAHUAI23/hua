import { describe, expect, test } from 'bun:test'

import { createErrorPayload, HttpError } from './http-error'

describe('http error payloads', () => {
  test('checkpoint errors localize the missing document names from their stable code', () => {
    const error = new HttpError(409, 'SCRIPT_CHECKPOINT_VALIDATION_REQUIRED', {
      fallbackMessage: 'Complete and save the current document before confirming.', params: { documents: '第3集正文' },
    })
    expect(error.messageKey).toBe('api_error_script_checkpoint_validation_required')
    expect(error.toLocalizedDetails('zh-Hans').message).toBe('以下必交付稿件缺失或为空，请补齐并保存后再确认：第3集正文。')
    expect(error.toLocalizedDetails('en').message).toContain('Required documents are missing or empty.')
  })

  test('localizes known message keys while preserving stable codes', () => {
    const error = new HttpError(401, 'INVALID_CREDENTIALS', {
      fallbackMessage: 'Invalid username or password.',
      messageKey: 'api_error_auth_invalid_credentials',
    })
    const messageKey = error.messageKey
    expect(messageKey).toBe('api_error_auth_invalid_credentials')
    if (!messageKey) {
      throw new Error('Expected message key.')
    }

    const english = createErrorPayload({
      code: error.code,
      fallbackMessage: error.fallbackMessage,
      locale: 'en',
      messageKey,
    })
    const chinese = createErrorPayload({
      code: error.code,
      fallbackMessage: error.fallbackMessage,
      locale: 'zh-Hans',
      messageKey,
    })

    expect(english.error.code).toBe('INVALID_CREDENTIALS')
    expect(chinese.error.code).toBe('INVALID_CREDENTIALS')
    expect(english.error.message).toBe('Invalid username or password.')
    expect(chinese.error.message).toBe('用户名或密码错误。')
  })

  test('includes structured validation issues without requiring localized params', () => {
    const payload = createErrorPayload({
      code: 'VALIDATION_FAILED',
      fallbackMessage: 'The request is invalid.',
      issues: [{ code: 'REQUIRED', message: 'Invalid input', path: ['email'] }],
      locale: 'zh-Hans',
      messageKey: 'api_error_validation_failed',
    })

    expect(payload.error.message).toBe('请求参数无效。')
    expect(payload.error.issues).toEqual([{ code: 'REQUIRED', message: 'Invalid input', path: ['email'] }])
  })
})
