import { expect, test } from 'bun:test'

import { createVolcengineProviderError } from '../../modules/tasks/api-formats/volcengine-ark/errors'
import {
  describeUpstreamFailure,
  redactUpstreamText,
  safeUpstreamMessage,
  streamFailure,
  UpstreamStreamError,
  upstreamFailureDetail,
  upstreamFailureParams,
  upstreamResultDetail,
} from './upstream-failure'

const KEY = 'sk-Zx9aQ2lmP0vR7tYk3BnW5cE1'
const ARK_KEY = '6f1c2b3a-9d8e-4f7a-b6c5-1e2d3c4b5a69'

test('the connection key never survives, whole or in fragments', () => {
  expect(redactUpstreamText(`Incorrect API key provided: ${KEY}`, [KEY])).toBe('Incorrect API key provided: ***')
  expect(redactUpstreamText(`key ${KEY.slice(0, 10)}**** is invalid`, [KEY])).not.toContain(KEY.slice(0, 10))
  expect(redactUpstreamText(`token ${ARK_KEY} has no access`, [ARK_KEY])).toBe('token *** has no access')
  expect(redactUpstreamText(`bad key fragment ${ARK_KEY.slice(9, 23)} here`, [ARK_KEY])).not.toContain(ARK_KEY.slice(9, 23))
})

test('credential-shaped text is masked even when the key is not known', () => {
  const masked = redactUpstreamText([
    'Authorization: Bearer abc.def.ghi',
    'api_key=supersecretvalue123',
    '"apiKey": "plainvalue"',
    'used sk-proj-AbCdEf123456',
    'ak AKLTYmQ0ZjE2NjM4ZjU3NDc',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig',
    'token Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z',
  ].join('\n'))
  for (const secret of ['abc.def.ghi', 'supersecretvalue123', 'plainvalue', 'AbCdEf123456', 'YmQ0ZjE2NjM4ZjU3NDc', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z']) {
    expect(masked).not.toContain(secret)
  }
})

test('signed URLs lose their query, data URLs their payload; request ids and codes survive', () => {
  const text = redactUpstreamText('image https://bucket.s3.example.com/a/b.png?X-Amz-Signature=abc123&X-Amz-Credential=AKIA1 is not accessible; data:image/png;base64,iVBORw0KGgo=')
  expect(text).toBe('image https://bucket.s3.example.com/a/b.png?… is not accessible; data:image/png;base64,…')
  const verdict = 'The request failed because the output video may be related to copyright restrictions. Request id: 021793368908085000000000000000000ffffac18033c80af9e'
  expect(redactUpstreamText(verdict)).toBe(verdict)
  expect(redactUpstreamText('InputImageSensitiveContentDetected.PrivacyInformation cgt-20251101123456-abcde')).toBe('InputImageSensitiveContentDetected.PrivacyInformation cgt-20251101123456-abcde')
})

test('web pages and control characters never become a message; long text is bounded', () => {
  expect(safeUpstreamMessage('<!DOCTYPE html><html><body>Not found</body></html>')).toBeUndefined()
  expect(safeUpstreamMessage('line one\n\tline\u0000two')).toBe('line one line two')
  expect(safeUpstreamMessage('x'.repeat(2_000))!.length).toBe(500)
})

test('an HTTP answer keeps its status, code, redacted message and request id; a transport failure has no detail', () => {
  const error = createVolcengineProviderError(`model is not open for key ${ARK_KEY}`, { code: 'ModelNotOpen', statusCode: 404, requestId: 'req-20251101-abcdef' })
  expect(upstreamFailureDetail(error, [ARK_KEY])).toEqual({
    httpStatus: 404, code: 'ModelNotOpen', message: 'model is not open for key ***', requestId: 'req-20251101-abcdef',
  })
  expect(upstreamFailureDetail(Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }))).toBeUndefined()
  const sdkError = Object.assign(new Error('Bad Request'), {
    statusCode: 400,
    responseBody: JSON.stringify({ error: { message: 'Invalid value for max_tokens', type: 'invalid_request_error', code: 'invalid_value' }, request_id: 'abc123def456' }),
  })
  expect(upstreamFailureDetail(sdkError)).toEqual({ httpStatus: 400, code: 'invalid_value', message: 'Invalid value for max_tokens', requestId: 'abc123def456' })
})

test('a failed task result keeps the upstream code and its message, request id included', () => {
  const detail = upstreamResultDetail({
    code: 'upstream_create_failed',
    message: 'The request failed because the output video may be related to copyright restrictions. Request id: 021793368908085000000000000000000ffffac18033c80af9e',
  })
  expect(detail).toMatchObject({ code: 'upstream_create_failed', requestId: '021793368908085000000000000000000ffffac18033c80af9e' })
  expect(upstreamFailureParams(detail)).toMatchObject({ upstreamCode: 'upstream_create_failed', upstreamRequestId: '021793368908085000000000000000000ffffac18033c80af9e' })
  expect(describeUpstreamFailure('The user-configured AI provider request failed', { httpStatus: 200, code: 'failed', message: 'blocked' }))
    .toBe('The user-configured AI provider request failed (HTTP 200, failed): blocked')
  // A sanitized error's own sentence is not the upstream speaking, so it is not repeated as if it were.
  expect(describeUpstreamFailure('The user-configured AI provider request failed', { httpStatus: 403, code: 'insufficient_user_quota', message: 'The user-configured AI provider request failed.' }))
    .toBe('The user-configured AI provider request failed (HTTP 403, insufficient_user_quota)')
})

test('an error the upstream sent inside its stream keeps its words, redacted, without a status', () => {
  // The AI SDK hands a streamed `{"error":{…}}` over as bare text or a bare object.
  const fromText = streamFailure("Invalid 'tools[13].name': string does not match pattern.")
  expect(fromText).toBeInstanceOf(UpstreamStreamError)
  expect(upstreamFailureDetail(fromText)).toEqual({ message: "Invalid 'tools[13].name': string does not match pattern." })
  const fromObject = streamFailure({ error: { message: `bad key ${KEY}`, type: 'upstream_error' } })
  expect(upstreamFailureDetail(fromObject, [KEY])).toEqual({ code: 'upstream_error', message: 'bad key ***' })
  // Wrapped by a caller, it is still found; a real Error passes through untouched.
  expect(upstreamFailureDetail(new Error('run failed', { cause: fromText }))?.message).toContain('tools[13].name')
  const own = new Error('ours')
  expect(streamFailure(own)).toBe(own)
  expect(upstreamFailureDetail(new Error('socket hang up'))).toBeUndefined()
})
