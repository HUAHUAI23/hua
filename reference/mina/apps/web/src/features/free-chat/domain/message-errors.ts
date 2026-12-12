import { ApiClientError } from '../../../lib/http'

/** The API reports this validation path for both new and existing conversations. */
export const isFreeChatMessageTooLongError = (error: unknown): error is ApiClientError => {
  if (!(error instanceof ApiClientError) || error.code !== 'VALIDATION_FAILED') return false
  return error.issues?.some(issue => {
    const path = issue.path
    return issue.code === 'TOO_BIG' && path.at(-1) === 'text' && typeof path.at(-2) === 'number' && path.at(-3) === 'parts'
  }) ?? false
}
