import { HttpError } from '../../lib/http/http-error'

export const helpErrors = {
  notFound: () => new HttpError(404, 'HELP_NOT_FOUND', { fallbackMessage: 'Not found.', messageKey: 'api_error_not_found' }),
  articleKeyTaken: () => new HttpError(409, 'HELP_ARTICLE_KEY_TAKEN', {
    fallbackMessage: 'An article with this key already exists.', messageKey: 'api_error_help_article_key_taken' }),
  staleEdit: () => new HttpError(409, 'HELP_EDIT_CONFLICT', {
    fallbackMessage: 'Someone else saved a newer version. Reload and edit again.', messageKey: 'api_error_help_edit_conflict' }),
  releaseConflict: () => new HttpError(409, 'HELP_RELEASE_CONFLICT', {
    fallbackMessage: 'The active release changed meanwhile. Reload and try again.', messageKey: 'api_error_help_release_conflict' }),
  nothingToPublish: () => new HttpError(422, 'HELP_NOTHING_TO_PUBLISH', {
    fallbackMessage: 'There is no published-ready article yet.', messageKey: 'api_error_help_nothing_to_publish' }),
  messageNotCancellable: () => new HttpError(409, 'HELP_MESSAGE_NOT_RUNNING', {
    fallbackMessage: 'This answer is no longer running.', messageKey: 'api_error_help_message_not_running' }),
  notAnswer: () => new HttpError(422, 'HELP_FEEDBACK_INVALID', {
    fallbackMessage: 'Only answers can be rated.', messageKey: 'api_error_help_feedback_invalid' }),
  recommendedModelUnavailable: () => new HttpError(422, 'HELP_MODEL_NOT_OFFERED', {
    fallbackMessage: 'The recommended model must be one the platform offers.', messageKey: 'api_error_help_model_not_offered' }),
  embeddingModelUnavailable: () => new HttpError(422, 'HELP_EMBEDDING_MODEL_UNAVAILABLE', {
    fallbackMessage: 'No platform language channel serves this embedding model.', messageKey: 'api_error_help_embedding_model_unavailable' }),
}
