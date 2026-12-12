/** The help assistant's API: typed JSON routes, and the streamed send read with fetch. */
import {
  HelpArticleViewSchema, HelpBootstrapSchema, HelpConversationDetailSchema, HelpConversationListResponseSchema, HelpConversationSchema,
  HelpStreamEventSchema, type HelpArea, type HelpLocale, type HelpStreamEvent, type SendHelpMessage,
} from '@mina/contracts/modules/product-help'
import { z } from 'zod'

import { webEnv } from '../../../config/env'
import { apiClient, getApiClientHeaders } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const Done = z.object({ success: z.literal(true) })

export const helpKeys = {
  bootstrap: (area: HelpArea, locale: HelpLocale) => ['help', 'bootstrap', area, locale] as const,
  conversations: () => ['help', 'conversations'] as const,
  conversation: (id: string) => ['help', 'conversation', id] as const,
  article: (key: string, locale: HelpLocale) => ['help', 'article', key, locale] as const,
}

export const getHelpBootstrap = async (area: HelpArea, locale: HelpLocale) =>
  readJson(await apiClient.api.help.bootstrap.$get({ query: { area, locale } }), HelpBootstrapSchema)
export const listHelpConversations = async () =>
  (await readJson(await apiClient.api.help.conversations.$get(), HelpConversationListResponseSchema)).items
export const getHelpConversation = async (conversationId: string) =>
  readJson(await apiClient.api.help.conversations[':conversationId'].$get({ param: { conversationId } }), HelpConversationDetailSchema)
export const updateHelpConversation = async (conversationId: string, json: { title?: string; model?: string | null }) =>
  (await readJson(await apiClient.api.help.conversations[':conversationId'].$patch({ param: { conversationId }, json }), z.object({ item: HelpConversationSchema }))).item
export const deleteHelpConversation = async (conversationId: string) =>
  readJson(await apiClient.api.help.conversations[':conversationId'].$delete({ param: { conversationId } }), Done)
export const cancelHelpMessage = async (messageId: string) =>
  readJson(await apiClient.api.help.messages[':messageId'].cancel.$post({ param: { messageId } }), Done)
export const rateHelpMessage = async (messageId: string, rating: 'up' | 'down' | null, note?: string) =>
  readJson(await apiClient.api.help.messages[':messageId'].feedback.$put({ param: { messageId }, json: { rating, ...(note ? { note } : {}) } }), Done)
export const getHelpArticle = async (key: string, locale: HelpLocale) =>
  (await readJson(await apiClient.api.help.articles[':key'].$get({ param: { key }, query: { locale } }), z.object({ item: HelpArticleViewSchema }))).item

/** Posts to a help streaming route and yields its server-sent events. */
export async function* streamHelpEvents(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<HelpStreamEvent> {
  const response = await fetch(`${webEnv.apiBaseUrl.replace(/\/$/, '')}${path}`, {
    method: 'POST', credentials: 'include', signal: signal ?? null,
    headers: { ...getApiClientHeaders(), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  })
  // A refusal before streaming starts is an ordinary API error.
  if (!response.ok || !response.body) { await readJson(response, z.unknown()); return }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end: number
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const data = buffer.slice(0, end).split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
      buffer = buffer.slice(end + 2)
      if (!data) continue
      const parsed = HelpStreamEventSchema.safeParse(JSON.parse(data))
      if (parsed.success) yield parsed.data
    }
  }
}

/** Sends a message. A dropped stream loses nothing: the server finishes and saves the turn. */
export const sendHelpMessage = (input: SendHelpMessage, signal?: AbortSignal) => streamHelpEvents('/api/help/messages', input, signal)
