import { describe, expect, test } from 'bun:test'

import { isContentRejectionError } from './task-error'

describe('isContentRejectionError', () => {
  test('recognizes classified moderation failures by message key or code', () => {
    expect(isContentRejectionError({ code: 'PROVIDER_OUTPUT_REJECTED', messageKey: 'api_error_provider_output_rejected' })).toBe(true)
    expect(isContentRejectionError({ messageKey: 'api_error_provider_content_rejected' })).toBe(true)
    expect(isContentRejectionError({ code: 'PROVIDER_INPUT_REJECTED' })).toBe(true)
  })

  test('recognizes a raw provider moderation code kept by async polling', () => {
    expect(isContentRejectionError({ code: 'OutputVideoSensitiveContentDetected' })).toBe(true)
  })

  test('leaves every other failure alone', () => {
    expect(isContentRejectionError({ code: 'PROVIDER_QUOTA_EXCEEDED', messageKey: 'api_error_provider_quota_exceeded' })).toBe(false)
    expect(isContentRejectionError({ code: 'TASK_SUBMISSION_UNCONFIRMED' })).toBe(false)
    expect(isContentRejectionError(undefined)).toBe(false)
  })
})
