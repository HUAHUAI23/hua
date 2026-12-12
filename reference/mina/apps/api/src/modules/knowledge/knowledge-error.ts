import type { KnowledgeErrorCode } from '@mina/contracts/modules/knowledge'
import type { HttpErrorParams } from '../../lib/http/http-error'
import { HttpError } from '../../lib/http/http-error'

export function knowledgeError(code: KnowledgeErrorCode, message: string, params?: HttpErrorParams): HttpError {
  const status = code === 'KNOWLEDGE_NOT_FOUND' ? 404 : code === 'KNOWLEDGE_REVISION_CONFLICT' || code === 'KNOWLEDGE_ACTIVE_RELEASE_CHANGED' || code === 'KNOWLEDGE_REFERENCE_PROTECTED' ? 409 : 422
  return new HttpError(status, code, { fallbackMessage: message, ...(params ? { params } : {}) })
}
