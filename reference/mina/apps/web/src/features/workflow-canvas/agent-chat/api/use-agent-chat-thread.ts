import { useCallback, useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChatThread, ChatThreadListResponse } from '@mina/contracts/modules/chat'

import { upsertChatThread, type AgentChatThreadListCache } from '../domain/chat-thread-cache'
import { chatKeys, type ChatThreadScope } from './chat-keys'
import { createChatThread, listChatThreads, updateChatThread } from './chat-client'

export interface AgentChatThreadController {
  activeThread: ChatThread | undefined
  createThread(): void
  createThreadAsync(): Promise<ChatThread>
  error: Error | null
  hasMoreThreads: boolean
  isCreating: boolean
  isLoading: boolean
  isLoadingMoreThreads: boolean
  loadMoreThreads(): void
  renameThread(threadId: string, title: string): void
  retry(): void
  selectThread(threadId: string): void
  threads: ChatThread[]
}

/**
 * Owns the per-scope chat thread list and the locally selected
 * conversation. The scope is a canvas or, for the series workbench, a
 * project (optionally narrowed by a stage purpose). The first thread
 * is created lazily when the panel opens with an empty history;
 * everything else (create, select, rename) is driven explicitly from
 * the UI.
 */
export const useAgentChatThread = (scope: ChatThreadScope, enabled: boolean): AgentChatThreadController => {
  const queryClient = useQueryClient()
  const [selectedThreadId, setSelectedThreadId] = useState<string | undefined>(undefined)
  const scopeKey = `${scope.workflowId ?? ''}|${scope.projectId ?? ''}|${scope.purpose ?? ''}|${scope.nodeId ?? ''}`

  const threadsQuery = useInfiniteQuery<ChatThreadListResponse, Error, { pages: ChatThreadListResponse[]; pageParams: Array<string | undefined> }, ReturnType<typeof chatKeys.threads>, string | undefined>({
    enabled,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listChatThreads(scope, {
      ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}),
      limit: 50,
    }),
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryKey: chatKeys.threads(scope),
  })
  const threads = useMemo(
    () => threadsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [threadsQuery.data],
  )

  const writeThreadToCache = useCallback(
    (thread: ChatThread) =>
      queryClient.setQueryData<AgentChatThreadListCache>(chatKeys.threads(scope), (current) =>
        upsertChatThread(current, thread, { insertIfMissing: true }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, scopeKey],
  )

  const createThreadMutation = useMutation({
    mutationFn: (ensure: boolean) => createChatThread(scope, { ensure }),
    onSuccess: ({ item }) => {
      writeThreadToCache(item)
      setSelectedThreadId(item.id)
    },
  })

  const renameThreadMutation = useMutation({
    mutationFn: ({ threadId, title }: { threadId: string; title: string }) =>
      updateChatThread(threadId, { title }),
    onSuccess: ({ item }) => writeThreadToCache(item),
  })

  const activeThread = useMemo(
    () => threads.find((thread) => thread.id === selectedThreadId) ?? threads[0],
    [selectedThreadId, threads],
  )

  // Bootstrap a first conversation once the panel is open and none exist yet.
  // A failed create stops the loop and waits for an explicit retry().
  const startThread = createThreadMutation.mutate
  const isCreating = createThreadMutation.isPending
  const createThreadFailed = createThreadMutation.isError
  useEffect(() => {
    if (enabled && threadsQuery.isSuccess && threads.length === 0 && !isCreating && !createThreadFailed) {
      startThread(true)
    }
  }, [createThreadFailed, enabled, isCreating, startThread, threads.length, threadsQuery.isSuccess])

  const createThread = useCallback(() => startThread(false), [startThread])
  const createThreadAsync = useCallback(
    async () => (await createThreadMutation.mutateAsync(false)).item,
    [createThreadMutation],
  )
  const selectThread = useCallback((threadId: string) => setSelectedThreadId(threadId), [])
  const renameThread = useCallback(
    (threadId: string, title: string) => {
      const trimmed = title.trim()
      const current = threads.find((thread) => thread.id === threadId)
      if (!trimmed || trimmed === current?.title) {
        return
      }
      renameThreadMutation.mutate({ threadId, title: trimmed })
    },
    [renameThreadMutation, threads],
  )

  const retry = useCallback(() => {
    if (createThreadFailed) {
      startThread(true)
      return
    }
    void threadsQuery.refetch()
  }, [createThreadFailed, startThread, threadsQuery])

  const loadMoreThreads = useCallback(() => {
    if (!threadsQuery.hasNextPage || threadsQuery.isFetchingNextPage) {
      return
    }
    void threadsQuery.fetchNextPage()
  }, [threadsQuery])

  return {
    activeThread,
    createThread,
    createThreadAsync,
    error: threadsQuery.error ?? createThreadMutation.error,
    hasMoreThreads: threadsQuery.hasNextPage,
    isCreating,
    isLoading: threadsQuery.isLoading || (!activeThread && isCreating),
    isLoadingMoreThreads: threadsQuery.isFetchingNextPage,
    loadMoreThreads,
    renameThread,
    retry,
    selectThread,
    threads,
  }
}
