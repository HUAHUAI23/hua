import { HttpError } from '../http/http-error'

/** Only attachment/upload failures; never serialize filenames, bodies or exception messages. */
export function attachmentRequestFailureLog(input: { method: string; path: string; requestId: string }, error: HttpError) {
  const upload = input.method === 'POST' && /^\/api\/media-objects(?:\/presigned-upload|\/[^/]+\/complete-upload)?$/.test(input.path)
  const prepare = input.method === 'POST' && /^\/api\/scripts\/[^/]+\/attachments\/prepare$/.test(input.path)
  const attachmentCode = /^(?:ATTACHMENT_|SCRIPT_ATTACHMENTS?_)/.test(error.code)
  if (!upload && !prepare && !attachmentCode) return undefined
  return { ...input, errorCode: error.code, httpStatus: error.status,
    failureStage: upload ? 'upload' : prepare || attachmentCode && input.method === 'POST' ? 'parse' : 'read' }
}
