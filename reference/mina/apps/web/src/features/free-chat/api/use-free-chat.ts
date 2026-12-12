import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import type { ChatMessage, ChatMessageListResponse } from '@mina/contracts/modules/chat'
import type {
  AutoCompaction, FreeChatConversation, FreeChatConversationListResponse, FreeChatConversationSummary, FreeChatLane, UpdateFreeChatConversationInput,
} from '@mina/contracts/modules/free-chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { mergeChatHistoryPage, shareChatMessageList, upsertChatMessage, type AgentChatMessageListCache } from '../../chat-core/domain/chat-message-cache'
import { useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'

type ListCache = InfiniteData<FreeChatConversationListResponse, string | undefined>

const PAGE = 40

/**
 * Put one conversation into every loaded list it belongs to: refresh it in place, or add it on top.
 * A project's list holds only that project's conversations, pinned ones included.
 */
export const upsertConversationSummary = (client: QueryClient, summary: FreeChatConversationSummary) => {
  for (const [key, data] of client.getQueriesData<ListCache>({ queryKey: freeChatKeys.conversationLists() })) {
    if (!data) continue
    const projectId = key[3] as string | undefined
    const q = key[2] as string
    const unfiled = key[4] === true
    if ((projectId && summary.projectId !== projectId) || (unfiled && summary.projectId) || (q && !summary.title?.toLowerCase().includes(q.toLowerCase()))) {
      client.setQueryData<ListCache>(key, withoutConversation(data, summary.id))
      continue
    }
    const pinned = Boolean(summary.pinnedAt) && !projectId
    const pages = data.pages.map((page, index) => ({
      ...page,
      pinned: index === 0 && pinned ? [summary, ...page.pinned.filter(item => item.id !== summary.id)] : page.pinned.filter(item => item.id !== summary.id),
      items: index === 0 && !pinned ? [summary, ...page.items.filter(item => item.id !== summary.id)] : page.items.filter(item => item.id !== summary.id),
    }))
    // Ordered by recency; an update that did not move it in time keeps its place.
    if (pages[0]) pages[0] = { ...pages[0], items: [...pages[0].items].sort((left, right) => (right.lastMessageAt ?? right.createdAt).localeCompare(left.lastMessageAt ?? left.createdAt)) }
    client.setQueryData<ListCache>(key, { ...data, pages })
  }
  client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(summary.id), current => {
    if (!current) return current
    // A summary out of any project carries no project id; drop the one the page had.
    const { packId: summaryPackId, ...summaryRest } = summary
    const { packId: _currentPackId, projectId: _previousProjectId, ...rest } = current
    return { ...rest, ...summaryRest, packId: summaryPackId !== undefined ? summaryPackId : current.packId }
  })
}

const withoutConversation = (data: ListCache, id: string): ListCache => ({ ...data, pages: data.pages.map(page => ({ ...page,
  pinned: page.pinned.filter(item => item.id !== id), items: page.items.filter(item => item.id !== id) })) })

export const removeConversationSummary = (client: QueryClient, id: string) => {
  for (const [key, data] of client.getQueriesData<ListCache>({ queryKey: freeChatKeys.conversationLists() })) {
    if (data) client.setQueryData<ListCache>(key, withoutConversation(data, id))
  }
}

export const upsertLane = (client: QueryClient, conversationId: string, lane: FreeChatLane) =>
  client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(conversationId), current => current ? {
    ...current, lanes: [...current.lanes.filter(item => item.id !== lane.id), lane].sort((left, right) => left.ordinal - right.ordinal),
  } : current)

export function useConversationList(q: string, { projectId, enabled = true, unfiled = false }: { projectId?: string; enabled?: boolean; unfiled?: boolean } = {}) {
  return useInfiniteQuery({
    enabled,
    staleTime: 15_000,
    queryKey: freeChatKeys.conversations(q, projectId, unfiled),
    queryFn: ({ pageParam }) => freeChatClient.conversations.list({ ...(pageParam ? { cursor: pageParam } : {}), ...(q ? { q } : {}), ...(projectId ? { projectId } : {}), ...(unfiled ? { unfiled: true } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextCursor,
  })
}

export function useConversation(id: string | undefined) {
  return useQuery({ enabled: Boolean(id), queryKey: freeChatKeys.conversation(id ?? 'none'), queryFn: () => freeChatClient.conversations.get(id!), retry: false })
}

/**
 * The newest page of the conversation, kept live by the thread socket; older pages are merged in
 * on demand. A long conversation never loads more than the reader asks for.
 */
export function useConversationMessages(id: string | undefined) {
  const client = useQueryClient()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const query = useQuery({
    enabled: Boolean(id),
    queryKey: freeChatKeys.messages(id ?? 'none'),
    queryFn: async ({ signal }) => {
      const page = await freeChatClient.messages.list(id!, { limit: PAGE }, signal)
      useAgentRunTimelineStore.getState().hydrateMessages(page.items)
      return page
    },
    structuralSharing: shareChatMessageList,
    retry: false,
  })
  const loadOlder = useCallback(async (): Promise<boolean> => {
    const cursor = client.getQueryData<AgentChatMessageListCache>(freeChatKeys.messages(id ?? 'none'))?.nextCursor
    if (!id || !cursor || loadingOlder) return false
    setLoadingOlder(true)
    try {
      const page = await freeChatClient.messages.list(id, { cursor, limit: 100 })
      useAgentRunTimelineStore.getState().hydrateMessages(page.items)
      client.setQueryData<AgentChatMessageListCache>(freeChatKeys.messages(id), current => {
        const merged = mergeChatHistoryPage(current, page)
        return page.nextCursor ? merged : { items: merged.items }
      })
      return true
    } finally { setLoadingOlder(false) }
  }, [client, id, loadingOlder])
  return { ...query, loadOlder, loadingOlder, hasOlder: Boolean(query.data?.nextCursor) }
}

export const writeMessages = (client: QueryClient, conversationId: string, messages: readonly ChatMessage[]) =>
  client.setQueryData<AgentChatMessageListCache>(freeChatKeys.messages(conversationId), current => {
    let next: ChatMessageListResponse | undefined = current
    for (const message of messages) next = upsertChatMessage(next, message)
    return next
  })

export function useOutline(id: string | undefined, enabled: boolean) {
  return useQuery({ enabled: Boolean(id) && enabled, queryKey: freeChatKeys.outline(id ?? 'none'), queryFn: () => freeChatClient.conversations.outline(id!), staleTime: 5_000 })
}

/** Outputs of the account's other conversations matching `q`, read after typing settles. */
export function useAccountOutputs(q: string, exclude: string | undefined, enabled: boolean, limit = 20, project?: string) {
  const [settled, setSettled] = useState(q)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(q), 200)
    return () => clearTimeout(timer)
  }, [q])
  return useQuery({
    enabled, queryKey: [...freeChatKeys.accountOutputs(settled.trim(), exclude), limit, project ?? ''], staleTime: 15_000, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => freeChatClient.outputs.listAccount({ ...(settled.trim() ? { q: settled.trim() } : {}), ...(exclude ? { exclude } : {}),
      ...(project ? { project } : {}), limit }, signal),
  })
}

export function useProjects() {
  return useQuery({ queryKey: freeChatKeys.projects(), queryFn: freeChatClient.projects.list, staleTime: 30_000 })
}

export function usePacks() {
  return useQuery({ queryKey: freeChatKeys.packs(), queryFn: freeChatClient.packs.list, staleTime: 30_000 })
}

export function useFreeChatSettings() {
  return useQuery({ queryKey: freeChatKeys.settings(), queryFn: freeChatClient.settings.get, staleTime: 60_000 })
}

/** Conversation-level edits with list and page caches kept in step. */
export function useConversationUpdate(id: string) {
  const client = useQueryClient()
  const m = useMessages()
  return useMutation({
    mutationFn: (input: UpdateFreeChatConversationInput) => freeChatClient.conversations.update(id, input),
    onSuccess: conversation => {
      client.setQueryData(freeChatKeys.conversation(id), conversation)
      upsertConversationSummary(client, conversation)
    },
    onError: error => toast.error(getErrorMessage(error, m.free_chat_action_failed())),
  })
}

export function useSaveAccountCompaction() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (value: AutoCompaction) => freeChatClient.settings.save(value),
    onSuccess: settings => {
      client.setQueryData(freeChatKeys.settings(), settings)
      for (const [key, data] of client.getQueriesData<FreeChatConversation>({ queryKey: [...freeChatKeys.all, 'conversation'] })) {
        if (data) client.setQueryData(key, { ...data, accountAutoCompaction: settings.autoCompaction })
      }
    },
  })
}

/** Start a conversation with its first message and open it. */
export function useStartConversation() {
  const client = useQueryClient()
  const navigate = useNavigate()
  return async (input: { packId: string | null; presetId: string | null; model: string | null; projectId?: string | undefined; text: string; outputIds: readonly string[] }) => {
    const created = await freeChatClient.conversations.create({
      packId: input.packId, presetId: input.presetId, ...(input.model ? { model: input.model } : {}), ...(input.projectId ? { projectId: input.projectId } : {}),
      message: { clientMessageId: crypto.randomUUID(), parts: [{ type: 'text', text: input.text }, ...input.outputIds.map(outputId => ({ type: 'output_ref' as const, outputId }))] },
    })
    client.setQueryData(freeChatKeys.conversation(created.item.id), created.item)
    if (created.message) writeMessages(client, created.item.id, [created.message])
    upsertConversationSummary(client, created.item)
    await navigate({ to: '/chat/$conversationId', params: { conversationId: created.item.id } })
  }
}
