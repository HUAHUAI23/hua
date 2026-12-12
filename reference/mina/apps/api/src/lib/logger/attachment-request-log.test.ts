import { expect, test } from 'bun:test'
import { HttpError } from '../http/http-error'
import { attachmentRequestFailureLog } from './attachment-request-log'

test('attachment logs distinguish upload, parse and read without private error contents', () => {
  const error = new HttpError(422, 'ATTACHMENT_PARSE_FAILED', 'PRIVATE FILE CONTENT / secret key')
  const base = { method: 'POST', requestId: 'request_1' }
  expect(attachmentRequestFailureLog({ ...base, path: '/api/scripts/script_1/attachments/prepare' }, error))
    .toEqual({ ...base, path: '/api/scripts/script_1/attachments/prepare', errorCode: 'ATTACHMENT_PARSE_FAILED', httpStatus: 422, failureStage: 'parse' })
  for (const path of ['/api/media-objects', '/api/media-objects/presigned-upload', '/api/media-objects/media_1/complete-upload']) {
    expect(attachmentRequestFailureLog({ ...base, path }, new HttpError(413, 'MEDIA_UPLOAD_TOO_LARGE', 'private'))?.failureStage).toBe('upload')
  }
  expect(attachmentRequestFailureLog({ ...base, path: '/api/scripts/script_1/stages/1/run' }, error)?.failureStage).toBe('parse')
  const read = attachmentRequestFailureLog({ ...base, method: 'GET', path: '/api/scripts/script_1/messages/message_1/attachments/0/text' }, new HttpError(404, 'ATTACHMENT_TEXT_NOT_FOUND', 'private'))
  expect(read?.failureStage).toBe('read')
  expect(JSON.stringify(read)).not.toContain('private')
  expect(JSON.stringify(attachmentRequestFailureLog({ ...base, path: '/api/scripts/script_1/attachments/prepare' }, error))).not.toContain('PRIVATE')
})

test('unrelated business errors do not become attachment warnings', () => {
  expect(attachmentRequestFailureLog({ method: 'POST', path: '/api/scripts', requestId: 'request_1' }, new HttpError(422, 'SCRIPT_INPUT_INVALID', 'private'))).toBeUndefined()
})
