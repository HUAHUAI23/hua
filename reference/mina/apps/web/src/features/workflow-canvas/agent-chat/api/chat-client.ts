import { AgentMessageTraceResponseSchema, type AgentMessageTraceResponse } from '@mina/contracts/modules/agent/llm-trace'
import { ExtractedDocumentSchema } from '@mina/contracts/modules/media/document-text'
import {
  ChatFilePartSchema,
  ChatMessageListResponseSchema,
  ChatMessageResponseSchema,
  ChatThreadListResponseSchema,
  ChatThreadResponseSchema,
  type ChatMessageListResponse,
  type ChatMessageResponse,
  type ChatThreadListResponse,
  type ChatThreadResponse,
  type CreateChatMessageInput,
  type ListChatThreadsQuery,
  type UpdateChatThreadInput,
} from '@mina/contracts/modules/chat'
import type { ChatThreadScope } from './chat-keys'
import { StoryDocumentResponseSchema, type StoryDocumentResponse } from '@mina/contracts/modules/series/story-document'

import { apiClient } from '../../../../lib/api-client'
import { readJson } from '../../../../lib/http'
import { getCurrentLocaleForRequest } from '../../../../app/locale-storage'
import { readStoredAuthToken } from '../../../auth/auth-session'
import { getAgentChatClientId } from '../../../chat-core/api/chat-ws'

export const listChatThreads = async (
  scope: ChatThreadScope,
  query: Partial<Pick<ListChatThreadsQuery, 'cursor' | 'limit'>> = {},
): Promise<ChatThreadListResponse> => {
  const response = await apiClient.api.chat.threads.$get({
    query: {
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 50,
      ...(scope.workflowId ? { workflowId: scope.workflowId } : {}),
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      ...(scope.nodeId ? { nodeId: scope.nodeId } : {}),
      ...(scope.purpose ? { purpose: scope.purpose } : {}),
    },
  })
  return readJson(response, ChatThreadListResponseSchema)
}

export const createChatThread = async (
  scope: ChatThreadScope,
  options: { ensure?: boolean } = {},
): Promise<ChatThreadResponse> => {
  const response = await apiClient.api.chat.threads.$post({
    json: {
      ...(scope.workflowId ? { workflowId: scope.workflowId } : {}),
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      ...(scope.nodeId ? { nodeId: scope.nodeId } : {}),
      ...(scope.purpose ? { purpose: scope.purpose } : {}),
      ...(options.ensure ? { ensure: true } : {}),
    },
  })
  return readJson(response, ChatThreadResponseSchema)
}

export const updateChatThread = async (
  threadId: string,
  input: UpdateChatThreadInput,
): Promise<ChatThreadResponse> => {
  const response = await apiClient.api.chat.threads[':threadId'].$patch({
    json: input,
    param: { threadId },
  })
  return readJson(response, ChatThreadResponseSchema)
}

export const listChatMessages = async (
  threadId: string,
  query: { cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<ChatMessageListResponse> => {
  const response = await apiClient.api.chat.threads[':threadId'].messages.$get({
    param: { threadId },
    query: {
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 50,
    },
  }, signal ? { init: { signal } } : {})
  return readJson(response, ChatMessageListResponseSchema)
}

export const getChatMessageSnapshot = async (threadId: string, messageId: string, signal: AbortSignal): Promise<ChatMessageResponse> => {
  const response = await apiClient.api.chat.threads[':threadId'].messages[':messageId'].$get({
    param: { threadId, messageId },
  }, { init: { signal } })
  return readJson(response, ChatMessageResponseSchema)
}

export const createChatMessage = async (
  threadId: string,
  input: CreateChatMessageInput,
): Promise<ChatMessageResponse> => {
  const token = readStoredAuthToken()
  const response = await apiClient.api.chat.threads[':threadId'].messages.$post({
    json: input,
    param: { threadId },
  }, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Mina-Client-Id': getAgentChatClientId(),
      'X-Mina-Locale': getCurrentLocaleForRequest(),
    },
  })
  return readJson(response, ChatMessageResponseSchema)
}

export const prepareChatAttachment = async (threadId: string, input: { mediaObjectId: string; name: string }) => {
  const response = await apiClient.api.chat.threads[':threadId'].attachments.prepare.$post({ param: { threadId }, json: input })
  return readJson(response, ChatFilePartSchema)
}

export const getChatAttachmentText = async (threadId: string, messageId: string, partIndex: number, signal: AbortSignal) => {
  const response = await apiClient.api.chat.threads[':threadId'].messages[':messageId'].attachments[':partIndex'].text.$get({
    param: { threadId, messageId, partIndex: String(partIndex) },
  }, { init: { signal } })
  return readJson(response, ExtractedDocumentSchema)
}

export const pinWorkflowStoryboard = async (
  workflowId: string,
  content: string,
): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api.workflows[':id']['story-documents'].$post({
    json: { content },
    param: { id: workflowId },
  })
  return readJson(response, StoryDocumentResponseSchema)
}

export const retryChatMessage = async (
  threadId: string,
  messageId: string,
): Promise<ChatMessageResponse> => {
  const token = readStoredAuthToken()
  const response = await apiClient.api.chat.threads[':threadId'].messages[':messageId'].retry.$post({
    param: { messageId, threadId },
  }, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Mina-Locale': getCurrentLocaleForRequest(),
    },
  })
  return readJson(response, ChatMessageResponseSchema)
}

export const cancelChatMessage = async (threadId: string, messageId: string): Promise<ChatMessageResponse> => {
  const response = await apiClient.api.chat.threads[':threadId'].messages[':messageId'].cancel.$post({
    param: { messageId, threadId },
  }, { init: { signal: AbortSignal.timeout(30_000) } })
  return readJson(response, ChatMessageResponseSchema)
}

export const getChatMessageTrace = async (
  threadId: string,
  messageId: string,
): Promise<AgentMessageTraceResponse> => {
  const response = await apiClient.api.chat.threads[':threadId'].messages[':messageId'].trace.$get({
    param: { messageId, threadId },
  })
  return readJson(response, AgentMessageTraceResponseSchema)
}
