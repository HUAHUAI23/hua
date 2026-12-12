import { HttpError } from '../../lib/http/http-error'

/** Free chat's user-facing errors; codes and message keys are stable contract (docs/design/free-chat/02 §4). */
export const conversationNotFound = () => new HttpError(404, 'FREE_CHAT_NOT_FOUND', { fallbackMessage: 'Conversation not found.', messageKey: 'api_error_free_chat_not_found' })
export const laneNotFound = () => new HttpError(404, 'FREE_CHAT_LANE_NOT_FOUND', { fallbackMessage: 'Lane not found.', messageKey: 'api_error_free_chat_lane_not_found' })
export const lanePreparing = () => new HttpError(409, 'FREE_CHAT_LANE_PREPARING', { fallbackMessage: 'This lane is still compressing its history.', messageKey: 'api_error_free_chat_lane_preparing' })
export const summaryFrozen = () => new HttpError(409, 'FREE_CHAT_SUMMARY_FROZEN', { fallbackMessage: 'The summary is fixed once the lane has its first message.', messageKey: 'api_error_free_chat_summary_frozen' })
export const editNotLatest = () => new HttpError(422, 'FREE_CHAT_EDIT_NOT_LATEST', { fallbackMessage: 'Only the latest turn can be edited in place.', messageKey: 'api_error_free_chat_edit_not_latest' })
export const outputNameTaken = () => new HttpError(409, 'FREE_CHAT_OUTPUT_NAME_TAKEN', { fallbackMessage: 'An output with this name already exists.', messageKey: 'api_error_free_chat_output_name_taken' })
export const outputUnavailable = () => new HttpError(422, 'FREE_CHAT_OUTPUT_UNAVAILABLE', { fallbackMessage: 'The referenced output is not available.', messageKey: 'api_error_free_chat_output_unavailable' })
export type FreeChatLimitKind = 'lanes' | 'outputs' | 'packs' | 'pinned' | 'presets' | 'projects' | 'references' | 'seed_ranges' | 'compaction_turns'
/** Each limit names what ran out, so the message can say which and how many. */
export const limitReached = (kind: FreeChatLimitKind, limit: number) => new HttpError(409, 'FREE_CHAT_LIMIT_REACHED', {
  fallbackMessage: `The limit of ${limit} ${kind} is reached.`, messageKey: `api_error_free_chat_limit_${kind}`, params: { kind, limit },
})
export const contextTooLarge = () => new HttpError(422, 'FREE_CHAT_CONTEXT_TOO_LARGE', { fallbackMessage: 'This message and its references exceed the model context.', messageKey: 'api_error_free_chat_context_too_large' })
export const projectNotFound = () => new HttpError(404, 'FREE_CHAT_PROJECT_NOT_FOUND', { fallbackMessage: 'Project not found.', messageKey: 'api_error_free_chat_project_not_found' })
export const packNotFound = () => new HttpError(404, 'FREE_CHAT_PACK_NOT_FOUND', { fallbackMessage: 'Prompt pack not found.', messageKey: 'api_error_free_chat_pack_not_found' })
export const presetNotFound = () => new HttpError(404, 'FREE_CHAT_PRESET_NOT_FOUND', { fallbackMessage: 'Prompt preset not found.', messageKey: 'api_error_free_chat_preset_not_found' })
export const packNotExportable = () => new HttpError(403, 'FREE_CHAT_PACK_NOT_EXPORTABLE', { fallbackMessage: 'Purchased packs cannot be exported.', messageKey: 'api_error_free_chat_pack_not_exportable' })
export const defaultPackLocked = () => new HttpError(409, 'FREE_CHAT_DEFAULT_PACK', { fallbackMessage: 'The default pack cannot be deleted.', messageKey: 'api_error_free_chat_default_pack' })
export const nothingToCompact = () => new HttpError(409, 'FREE_CHAT_NOTHING_TO_COMPACT', { fallbackMessage: 'There is nothing to compress yet.', messageKey: 'api_error_free_chat_nothing_to_compact' })
export const compactionNotFound = () => new HttpError(404, 'FREE_CHAT_COMPACTION_NOT_FOUND', { fallbackMessage: 'That summary no longer exists.', messageKey: 'api_error_free_chat_compaction_not_found' })
export const carryInvalid = () => new HttpError(422, 'FREE_CHAT_CARRY_INVALID', { fallbackMessage: 'The selected history does not belong to this conversation.', messageKey: 'api_error_free_chat_carry_invalid' })
export const runInProgress = () => new HttpError(409, 'FREE_CHAT_RUN_IN_PROGRESS', { fallbackMessage: 'Wait for the current reply to finish.', messageKey: 'api_error_free_chat_run_in_progress' })
