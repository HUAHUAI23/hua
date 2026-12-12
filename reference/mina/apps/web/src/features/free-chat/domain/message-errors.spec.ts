import { expect, test } from 'bun:test'

import { ApiClientError } from '../../../lib/http'
import { isFreeChatMessageTooLongError } from './message-errors'

test('recognizes oversized message validation for new conversations', () => {
  const error = new ApiClientError(400, 'VALIDATION_FAILED', 'zh-Hans', '请求参数无效。', undefined, [
    { path: ['message', 'parts', 0, 'text'], code: 'TOO_BIG', message: 'Too big' },
  ])
  expect(isFreeChatMessageTooLongError(error)).toBe(true)
})

test('recognizes oversized message validation for existing conversations', () => {
  const error = new ApiClientError(400, 'VALIDATION_FAILED', 'zh-Hans', '请求参数无效。', undefined, [
    { path: ['parts', 0, 'text'], code: 'TOO_BIG', message: 'Too big' },
  ])
  expect(isFreeChatMessageTooLongError(error)).toBe(true)
})

test('does not replace unrelated validation errors', () => {
  const error = new ApiClientError(400, 'VALIDATION_FAILED', 'zh-Hans', '请求参数无效。', undefined, [
    { path: ['laneId'], code: 'REQUIRED', message: 'Required' },
  ])
  expect(isFreeChatMessageTooLongError(error)).toBe(false)
})
