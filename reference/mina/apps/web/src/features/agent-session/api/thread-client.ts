import { ChatMessageListResponseSchema, ChatMessageResponseSchema, type ChatMessageListResponse } from '@mina/contracts/modules/chat'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const thread = apiClient.api.chat.threads[':threadId']

/** A session's conversation is a chat thread: its messages are read, stopped and retried through the chat runtime's own routes. */
export const threadClient = {
  list: async (threadId: string, query: { cursor?: string; limit?: number }, signal?: AbortSignal): Promise<ChatMessageListResponse> =>
    readJson(await thread.messages.$get({ param: { threadId }, query: { ...(query.cursor ? { cursor: query.cursor } : {}), limit: query.limit ?? 40 } },
      signal ? { init: { signal } } : {}), ChatMessageListResponseSchema),
  get: async (threadId: string, messageId: string, signal?: AbortSignal) =>
    (await readJson(await thread.messages[':messageId'].$get({ param: { threadId, messageId } }, signal ? { init: { signal } } : {}), ChatMessageResponseSchema)).item,
  retry: async (threadId: string, messageId: string) =>
    (await readJson(await thread.messages[':messageId'].retry.$post({ param: { threadId, messageId } }), ChatMessageResponseSchema)).item,
}
