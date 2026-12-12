import { z } from 'zod'
import { ChatMessageListResponseSchema, ChatMessageResponseSchema, type ChatMessageListResponse } from '@mina/contracts/modules/chat'
import {
  CarryPreviewResponseSchema, FreeChatAccountOutputListResponseSchema, FreeChatAccountOutputResponseSchema, FreeChatConversationListResponseSchema, FreeChatConversationResponseSchema, FreeChatCreateResponseSchema,
  FreeChatLaneCarryDetailResponseSchema, FreeChatLaneResponseSchema, FreeChatMessageVersionListResponseSchema, FreeChatOutlineSchema,
  FreeChatOutputResponseSchema, FreeChatOutputRevisionListResponseSchema, FreeChatOutputRevisionSchema, FreeChatPackExportResponseSchema,
  FreeChatPackImportPreviewResponseSchema, FreeChatPackListResponseSchema, FreeChatPackResponseSchema, FreeChatPresetResponseSchema,
  FreeChatProjectListResponseSchema, FreeChatProjectResponseSchema,
  FreeChatSendResponseSchema, FreeChatSettingsResponseSchema, LaneCompactionListResponseSchema, LaneCompactionResponseSchema,
  type AutoCompaction, type CarryPreviewRequest, type CollectFreeChatOutputInput, type CreateFreeChatConversationInput,
  type CreateFreeChatLaneInput, type FreeChatPackExport, type SendFreeChatMessageInput, type UpdateFreeChatConversationInput,
} from '@mina/contracts/modules/free-chat'

import { apiClient, getApiClientHeaders } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { getAgentChatClientId } from '../../chat-core/api/chat-ws'

const Ok = z.object({ ok: z.literal(true) })
const api = apiClient.api['free-chat']
const client = { headers: () => ({ ...getApiClientHeaders(), 'X-Mina-Client-Id': getAgentChatClientId() }) }
const conversation = (conversationId: string) => ({ param: { conversationId } })
const lane = (conversationId: string, laneId: string) => ({ param: { conversationId, laneId } })
const output = (conversationId: string, outputId: string) => ({ param: { conversationId, outputId } })
const message = (conversationId: string, messageId: string) => ({ param: { conversationId, messageId } })

/** Every request free chat makes; message pages, cancel and trace use the chat runtime's routes. */
export const freeChatClient = {
  conversations: {
    list: async (query: { cursor?: string; q?: string; projectId?: string; unfiled?: boolean; limit?: number }) =>
      readJson(await api.conversations.$get({ query: { ...(query.cursor ? { cursor: query.cursor } : {}), ...(query.q ? { q: query.q } : {}),
        ...(query.projectId ? { projectId: query.projectId } : {}), ...(query.unfiled ? { unfiled: 'true' as const } : {}), limit: String(query.limit ?? 30) } }), FreeChatConversationListResponseSchema),
    create: async (json: CreateFreeChatConversationInput) => readJson(await api.conversations.$post({ json }, client), FreeChatCreateResponseSchema),
    get: async (id: string) => (await readJson(await api.conversations[':conversationId'].$get(conversation(id)), FreeChatConversationResponseSchema)).item,
    update: async (id: string, json: UpdateFreeChatConversationInput) =>
      (await readJson(await api.conversations[':conversationId'].$patch({ ...conversation(id), json }), FreeChatConversationResponseSchema)).item,
    remove: async (id: string) => readJson(await api.conversations[':conversationId'].$delete(conversation(id)), Ok),
    restore: async (id: string) => (await readJson(await api.conversations[':conversationId'].restore.$post(conversation(id)), FreeChatConversationResponseSchema)).item,
    outline: async (id: string) => readJson(await api.conversations[':conversationId'].outline.$get({ ...conversation(id), query: {} }), FreeChatOutlineSchema),
  },
  messages: {
    /** Pages of the conversation's timeline, newest first, through the chat runtime. */
    list: async (threadId: string, query: { cursor?: string; limit?: number; laneId?: string }, signal?: AbortSignal): Promise<ChatMessageListResponse> =>
      readJson(await apiClient.api.chat.threads[':threadId'].messages.$get({ param: { threadId }, query: {
        ...(query.cursor ? { cursor: query.cursor } : {}), ...(query.laneId ? { laneId: query.laneId } : {}), limit: query.limit ?? 40,
      } }, signal ? { init: { signal } } : {}), ChatMessageListResponseSchema),
    get: async (threadId: string, messageId: string, signal?: AbortSignal) =>
      readJson(await apiClient.api.chat.threads[':threadId'].messages[':messageId'].$get({ param: { threadId, messageId } }, signal ? { init: { signal } } : {}), ChatMessageResponseSchema),
    send: async (id: string, json: SendFreeChatMessageInput) =>
      (await readJson(await api.conversations[':conversationId'].messages.$post({ ...conversation(id), json }, client), FreeChatSendResponseSchema)).item,
    regenerate: async (id: string, messageId: string, model?: string) =>
      (await readJson(await api.conversations[':conversationId'].messages[':messageId'].regenerate.$post({ ...message(id, messageId), json: model ? { model } : {} }), FreeChatSendResponseSchema)).item,
    edit: async (id: string, messageId: string, parts: SendFreeChatMessageInput['parts']) =>
      (await readJson(await api.conversations[':conversationId'].messages[':messageId'].edit.$post({ ...message(id, messageId), json: { parts } }), FreeChatSendResponseSchema)).item,
    selectVersion: async (id: string, messageId: string, version: number) =>
      readJson(await api.conversations[':conversationId'].messages[':messageId'].version.$put({ ...message(id, messageId), json: { version } }), ChatMessageListResponseSchema),
    versions: async (id: string, messageId: string) =>
      (await readJson(await api.conversations[':conversationId'].messages[':messageId'].versions.$get(message(id, messageId)), FreeChatMessageVersionListResponseSchema)).items,
    cancel: async (threadId: string, messageId: string) =>
      readJson(await apiClient.api.chat.threads[':threadId'].messages[':messageId'].cancel.$post({ param: { threadId, messageId } }), ChatMessageResponseSchema),
    retry: async (threadId: string, messageId: string) =>
      readJson(await apiClient.api.chat.threads[':threadId'].messages[':messageId'].retry.$post({ param: { threadId, messageId } }), ChatMessageResponseSchema),
  },
  lanes: {
    create: async (id: string, json: CreateFreeChatLaneInput) =>
      (await readJson(await api.conversations[':conversationId'].lanes.$post({ ...conversation(id), json }, client), FreeChatLaneResponseSchema)).item,
    preview: async (id: string, json: CarryPreviewRequest) =>
      (await readJson(await api.conversations[':conversationId'].lanes['carry-preview'].$post({ ...conversation(id), json }), CarryPreviewResponseSchema)).item,
    update: async (id: string, laneId: string, json: { name?: string; autoCompaction?: AutoCompaction | null }) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].$patch({ ...lane(id, laneId), json }), FreeChatLaneResponseSchema)).item,
    activate: async (id: string, laneId: string) => readJson(await api.conversations[':conversationId'].lanes[':laneId'].activate.$post(lane(id, laneId)), Ok),
    carry: async (id: string, laneId: string) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].carry.$get(lane(id, laneId)), FreeChatLaneCarryDetailResponseSchema)).item,
    regenerateSummary: async (id: string, laneId: string, json: { detail?: AutoCompaction['detail']; focus?: string; model?: string }) =>
      readJson(await api.conversations[':conversationId'].lanes[':laneId'].summary.regenerate.$post({ ...lane(id, laneId), json }), Ok),
    editSummary: async (id: string, laneId: string, text: string) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].summary.$put({ ...lane(id, laneId), json: { text } }), FreeChatLaneResponseSchema)).item,
    skipSummary: async (id: string, laneId: string) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].summary.skip.$post(lane(id, laneId)), FreeChatLaneResponseSchema)).item,
    compactions: async (id: string, laneId: string) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].compactions.$get(lane(id, laneId)), LaneCompactionListResponseSchema)).items,
    compaction: async (id: string, laneId: string, seq: number) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].compactions[':seq'].$get({ param: { conversationId: id, laneId, seq: String(seq) } }), LaneCompactionResponseSchema)).item,
    editCompaction: async (id: string, laneId: string, summary: string) =>
      (await readJson(await api.conversations[':conversationId'].lanes[':laneId'].compactions.latest.$put({ ...lane(id, laneId), json: { summary } }), LaneCompactionResponseSchema)).item,
    revertCompaction: async (id: string, laneId: string) =>
      readJson(await api.conversations[':conversationId'].lanes[':laneId'].compactions.latest.revert.$post(lane(id, laneId)), Ok),
    compactNow: async (id: string, laneId: string) => readJson(await api.conversations[':conversationId'].lanes[':laneId'].compact.$post(lane(id, laneId)), Ok),
  },
  outputs: {
    /** Outputs of the account's other conversations; any of them can be referenced here. */
    listAccount: async (query: { q?: string; exclude?: string; project?: string; limit?: number }, signal?: AbortSignal) =>
      (await readJson(await api.outputs.$get({ query: { ...(query.q ? { q: query.q } : {}), ...(query.exclude ? { exclude: query.exclude } : {}),
        ...(query.project ? { project: query.project } : {}), limit: String(query.limit ?? 20) } },
        signal ? { init: { signal } } : {}), FreeChatAccountOutputListResponseSchema)).items,
    getAccount: async (outputId: string) => (await readJson(await api.outputs[':outputId'].$get({ param: { outputId } }), FreeChatAccountOutputResponseSchema)).item,
    get: async (id: string, outputId: string) =>
      (await readJson(await api.conversations[':conversationId'].outputs[':outputId'].$get(output(id, outputId)), FreeChatOutputResponseSchema)).item,
    collect: async (id: string, json: CollectFreeChatOutputInput) =>
      (await readJson(await api.conversations[':conversationId'].outputs.$post({ ...conversation(id), json }), FreeChatOutputResponseSchema)).item,
    update: async (id: string, outputId: string, json: { name?: string; content?: string }) =>
      (await readJson(await api.conversations[':conversationId'].outputs[':outputId'].$patch({ ...output(id, outputId), json }), FreeChatOutputResponseSchema)).item,
    remove: async (id: string, outputId: string) => readJson(await api.conversations[':conversationId'].outputs[':outputId'].$delete(output(id, outputId)), Ok),
    revisions: async (id: string, outputId: string) =>
      (await readJson(await api.conversations[':conversationId'].outputs[':outputId'].revisions.$get(output(id, outputId)), FreeChatOutputRevisionListResponseSchema)).items,
    revision: async (id: string, outputId: string, revision: number) =>
      (await readJson(await api.conversations[':conversationId'].outputs[':outputId'].revisions[':revision'].$get({ param: { conversationId: id, outputId, revision: String(revision) } }),
        z.object({ item: FreeChatOutputRevisionSchema }))).item,
  },
  projects: {
    list: async () => (await readJson(await api.projects.$get(), FreeChatProjectListResponseSchema)).items,
    get: async (projectId: string) => (await readJson(await api.projects[':projectId'].$get({ param: { projectId } }), FreeChatProjectResponseSchema)).item,
    create: async (name: string) => (await readJson(await api.projects.$post({ json: { name } }), FreeChatProjectResponseSchema)).item,
    rename: async (projectId: string, name: string) => (await readJson(await api.projects[':projectId'].$patch({ param: { projectId }, json: { name } }), FreeChatProjectResponseSchema)).item,
    remove: async (projectId: string) => readJson(await api.projects[':projectId'].$delete({ param: { projectId } }), Ok),
  },
  packs: {
    list: async () => (await readJson(await api.packs.$get(), FreeChatPackListResponseSchema)).items,
    create: async (json: { name: string; description?: string }) => (await readJson(await api.packs.$post({ json }), FreeChatPackResponseSchema)).item,
    update: async (packId: string, json: { name?: string; description?: string }) =>
      (await readJson(await api.packs[':packId'].$patch({ param: { packId }, json }), FreeChatPackResponseSchema)).item,
    remove: async (packId: string) => readJson(await api.packs[':packId'].$delete({ param: { packId } }), Ok),
    reorder: async (ids: string[]) => readJson(await api.packs.order.$put({ json: { ids } }), Ok),
    reorderPresets: async (packId: string, ids: string[]) => readJson(await api.packs[':packId'].presets.order.$put({ param: { packId }, json: { ids } }), Ok),
    export: async (packId: string) => (await readJson(await api.packs[':packId'].export.$get({ param: { packId } }), FreeChatPackExportResponseSchema)).data,
    previewImport: async (data: FreeChatPackExport) => (await readJson(await api.packs.import.preview.$post({ json: { data } }), FreeChatPackImportPreviewResponseSchema)).item,
    import: async (data: FreeChatPackExport) => (await readJson(await api.packs.import.$post({ json: { data } }), FreeChatPackResponseSchema)).item,
  },
  presets: {
    get: async (presetId: string) => (await readJson(await api.presets[':presetId'].$get({ param: { presetId } }), FreeChatPresetResponseSchema)).item,
    create: async (packId: string, json: { name: string; summary?: string; systemPrompt?: string }) =>
      (await readJson(await api.packs[':packId'].presets.$post({ param: { packId }, json }), FreeChatPresetResponseSchema)).item,
    update: async (presetId: string, json: { name?: string; summary?: string; systemPrompt?: string; packId?: string }) =>
      (await readJson(await api.presets[':presetId'].$patch({ param: { presetId }, json }), FreeChatPresetResponseSchema)).item,
    duplicate: async (presetId: string, packId?: string) =>
      (await readJson(await api.presets[':presetId'].duplicate.$post({ param: { presetId }, json: packId ? { packId } : {} }), FreeChatPresetResponseSchema)).item,
    remove: async (presetId: string) => readJson(await api.presets[':presetId'].$delete({ param: { presetId } }), Ok),
  },
  settings: {
    get: async () => (await readJson(await api.settings.$get(), FreeChatSettingsResponseSchema)).item,
    save: async (autoCompaction: AutoCompaction) => (await readJson(await api.settings.$put({ json: { autoCompaction } }), FreeChatSettingsResponseSchema)).item,
  },
}
