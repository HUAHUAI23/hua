import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  Library,
  Loader2,
  MoreHorizontal,
  PanelRightClose,
  Plus,
  RefreshCw,
  Settings,
} from 'lucide-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import { Button } from '@mina/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { useStickToBottom } from 'use-stick-to-bottom'

import { useAgentChatUiStore } from '../store/agent-chat-ui-store'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { mergeChatHistoryPage, upsertChatMessage, type AgentChatMessageListCache } from '../../../chat-core/domain/chat-message-cache'
import { useChatMessages } from '../api/use-chat-messages'
import { chatKeys } from '../api/chat-keys'
import { listChatMessages, retryChatMessage } from '../api/chat-client'
import type { AgentChatThreadController } from '../api/use-agent-chat-thread'
import { AgentChatHeaderButton } from './AgentChatHeaderButton'
import { AgentMessageList, type AgentMessageRenderer } from './AgentMessageList'
import { AgentMessageNavigator } from './AgentMessageNavigator'
import { AgentThreadHistoryMenu } from './AgentThreadHistoryMenu'
import { AgentThreadTitle } from './AgentThreadTitle'
import { AgentChatComposer } from './AgentChatComposer'
import type { AgentChatSubmission } from './use-agent-chat-composer'
import type { AgentChatSurface } from '../domain/chat-surface'
import { messagesForDocumentBatch } from '../domain/chat-batch-scope'
import { useAgentRunTimelineStore } from '../plan/run-timeline-store'

interface AgentMessageCardProps {
  renderMessage?: AgentMessageRenderer | undefined
  transcriptFooter?: ReactNode
  /**
   * Where the conversation *is* the surface (the series workbench's
   * script stage), there is nothing to close — the canvas panel is the
   * only place that affordance means anything.
   */
  closable?: boolean
  composerDisabledText?: string | undefined
  composer?: ReactNode
  /** Optional stage controls rendered directly above the composer. */
  composerBefore?: ReactNode
  contextBar?: ReactNode
  headerMeta?: ReactNode
  controller: AgentChatThreadController
  documentBatchId?: string | undefined
  /** Optional hard binding for embedded stage conversations. */
  fixedChainKey?: ChainKey | undefined
  /** What an empty transcript shows instead of a bare "no messages". */
  emptyState?: ReactNode
  onClose(): void
  onSubmitted?: (message: AgentChatSubmission) => void
  /** Episode identity used to keep historical plan cards in their original canvas section. */
  planEpisodeId?: string | undefined
  /**
   * 'stage' strips the canvas-only chrome the workbench has no use
   * for — thread switching, the chain picker, the canvas resource and
   * settings entries — and shows the stage's name instead.
   */
  surface?: 'canvas' | 'stage' | AgentChatSurface
  title?: string
}

export function AgentMessageCard({
  renderMessage,
  transcriptFooter,
  closable = true,
  composerDisabledText,
  composer,
  composerBefore,
  contextBar,
  headerMeta,
  controller,
  documentBatchId,
  emptyState,
  fixedChainKey,
  onClose,
  onSubmitted,
  planEpisodeId,
  surface = 'canvas',
  title,
}: AgentMessageCardProps) {
  const surfaceDescriptor: AgentChatSurface = typeof surface === 'string'
    ? surface === 'stage'
      ? { attachments: 'any', kind: 'stage', showChainPicker: false, showThreadHistory: false }
      : { attachments: 'any', kind: 'canvas', showChainPicker: true, showThreadHistory: true }
    : surface
  const m = useMessages()
  const { activeThread } = controller
  const threadId = activeThread?.id
  const threadError = controller.error
  const threadLoading = controller.isLoading
  const onThreadRetry = controller.retry
  const queryClient = useQueryClient()
  const assetsPanelOpen = useAgentChatUiStore((state) => state.assetsPanelOpen)
  const setAssetsPanelOpen = useAgentChatUiStore((state) => state.setAssetsPanelOpen)
  const olderPageScrollRef = useRef<{ height: number; top: number } | undefined>(undefined)
  const scrollElementRef = useRef<HTMLElement | null>(null)
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | undefined>(undefined)
  const [transcriptScope, setTranscriptScope] = useState<'stage' | 'all'>('stage')
  const highlightTimerRef = useRef<number | undefined>(undefined)
  const { contentRef, isAtBottom, scrollRef, scrollToBottom, stopScroll } = useStickToBottom({
    initial: 'instant',
    resize: { damping: 0.72, mass: 1.12, stiffness: 0.08 },
  })
  const setScrollRef = useCallback((node: HTMLDivElement | null) => {
    scrollElementRef.current = node
    scrollRef(node)
  }, [scrollRef])
  const messagesQuery = useChatMessages(threadId)
  const historyMessages = messagesQuery.data?.items
  // Hydrate from REST history, before filtering by the live timeline. A
  // filtered list changes whenever hydration updates the store, so syncing
  // that list back from the child creates a render/effect feedback loop.
  useEffect(() => {
    if (historyMessages) useAgentRunTimelineStore.getState().hydrateMessages(historyMessages)
  }, [historyMessages])
  const liveTimelines = useAgentRunTimelineStore((state) => state.timelineByMessageId)
  const messages = useMemo(
    () => documentBatchId ? messagesForDocumentBatch(historyMessages ?? [], documentBatchId, liveTimelines) : historyMessages ?? [],
    [historyMessages, documentBatchId, liveTimelines],
  )
  const nextCursor = messagesQuery.data?.nextCursor
  const loadMoreMutation = useMutation({
    mutationFn: async (input: { cursor: string; threadId: string }) =>
      listChatMessages(input.threadId, { cursor: input.cursor }),
    onMutate: (input) => {
      if (input.threadId !== threadId || input.cursor !== nextCursor) {
        return undefined
      }
      stopScroll()
      const scroller = scrollElementRef.current
      olderPageScrollRef.current = scroller
        ? { height: scroller.scrollHeight, top: scroller.scrollTop }
        : undefined
    },
    onSuccess: (response, input) => {
      if (input.threadId !== threadId || input.cursor !== nextCursor) {
        return
      }
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(input.threadId),
        (current) => mergeChatHistoryPage(current, response),
      )
      window.requestAnimationFrame(() => {
        const scroller = scrollElementRef.current
        const previous = olderPageScrollRef.current
        if (!scroller || !previous) {
          return
        }
        scroller.scrollTop = scroller.scrollHeight - previous.height + previous.top
      })
    },
  })
  const retryMessageMutation = useMutation({
    mutationFn: async (messageId: string) => {
      if (!threadId) {
        throw new Error('Chat thread is not ready.')
      }
      return retryChatMessage(threadId, messageId)
    },
    onSuccess: (response) => {
      if (!threadId) {
        return
      }
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(threadId),
        (current) => upsertChatMessage(current, response.item),
      )
    },
  })
  const highlightMessage = (messageId: string) => {
    setHighlightedMessageId(messageId)
    if (highlightTimerRef.current !== undefined) {
      window.clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMessageId(undefined)
      highlightTimerRef.current = undefined
    }, 1400)
  }
  useEffect(() => () => {
    if (highlightTimerRef.current !== undefined) {
      window.clearTimeout(highlightTimerRef.current)
    }
  }, [])
  return (
    <section className={contextBar
      ? 'mina-wc-agent-message-card grid h-full min-h-0 w-full min-w-0 flex-1 grid-rows-[44px_auto_minmax(0,1fr)_auto] overflow-hidden bg-background text-foreground'
      : 'mina-wc-agent-message-card grid h-full min-h-0 w-full min-w-0 flex-1 grid-rows-[44px_minmax(0,1fr)_auto] overflow-hidden bg-background text-foreground'}>
      <header className="flex min-w-0 items-center justify-between gap-1 px-2">
        {surfaceDescriptor.kind !== 'canvas' ? (
          <div className="flex min-w-0 items-center gap-2 px-2"><span className="shrink-0 text-sm font-semibold">{title}</span>{headerMeta ? <span className="truncate text-xs text-muted-foreground">{headerMeta}</span> : null}</div>
        ) : (
        <AgentThreadTitle
          disabled={!threadId}
          onRename={(title) => {
            if (threadId) {
              controller.renameThread(threadId, title)
            }
          }}
          title={activeThread?.title}
        />
        )}
        {/* Four controls only: new, history, overflow, close. Everything else lives in
            the overflow menu so the header stays as quiet as the ShareBrain one. */}
        <div className="flex flex-none items-center gap-0.5">
          {surfaceDescriptor.showThreadHistory ? (
          <>
          <HoverTooltip label={m.workflow_canvas_agent_new_conversation()} side="bottom">
            <AgentChatHeaderButton
              aria-label={m.workflow_canvas_agent_new_conversation()}
              disabled={controller.isCreating}
              onClick={controller.createThread}
            >
              <Plus aria-hidden="true" />
            </AgentChatHeaderButton>
          </HoverTooltip>
          <AgentThreadHistoryMenu controller={controller} />
          <AgentMessageNavigator messages={messages} onJump={highlightMessage} scrollRef={scrollElementRef} />
          {surfaceDescriptor.kind === 'canvas' ? <DropdownMenu>
            <HoverTooltip label={m.workflow_canvas_agent_more_actions()} side="bottom">
              <DropdownMenuTrigger asChild>
                <AgentChatHeaderButton aria-label={m.workflow_canvas_agent_more_actions()}>
                  <MoreHorizontal aria-hidden="true" />
                </AgentChatHeaderButton>
              </DropdownMenuTrigger>
            </HoverTooltip>
            <DropdownMenuContent align="end" className="w-44" sideOffset={6}>
              <DropdownMenuItem
                aria-expanded={assetsPanelOpen}
                onSelect={() => setAssetsPanelOpen(!assetsPanelOpen)}
              >
                <Library aria-hidden="true" />
                {m.workflow_canvas_agent_resources()}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => useAgentChatUiStore.getState().setSettingsPanelOpen(true)}>
                <Settings aria-hidden="true" />
                {m.workflow_canvas_agent_settings()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu> : null}
          </>
          ) : null}
          {closable ? (
            <HoverTooltip label={m.workflow_canvas_agent_close()} side="bottom">
              <AgentChatHeaderButton aria-label={m.workflow_canvas_agent_close()} onClick={onClose}>
                <PanelRightClose aria-hidden="true" />
              </AgentChatHeaderButton>
            </HoverTooltip>
          ) : null}
        </div>
      </header>
      {contextBar}
      <div className="relative min-h-0">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          {(surfaceDescriptor.kind === 'stage' || surfaceDescriptor.kind === 'section') && surfaceDescriptor.chainKey ? (
            <div className="flex h-9 flex-none items-center justify-center border-y border-border bg-muted/40 px-3">
              <ToggleGroup
                aria-label={m.workflow_canvas_agent_stage_filter()}
                className="rounded-md bg-muted p-0.5"
                onValueChange={(value) => {
                  if (value === 'stage' || value === 'all') {
                    setTranscriptScope(value)
                  }
                }}
                spacing={0.5}
                type="single"
                value={transcriptScope}
              >
                <ToggleGroupItem className="h-6 rounded-sm px-2 text-micro" size="sm" value="stage">
                  {m.workflow_canvas_agent_stage_filter_current()}
                </ToggleGroupItem>
                <ToggleGroupItem className="h-6 rounded-sm px-2 text-micro" size="sm" value="all">
                  {m.workflow_canvas_agent_stage_filter_all()}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          ) : null}
          <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain" data-chat-scroll-viewport ref={setScrollRef}>
            <div className={`mx-auto grid min-h-full w-full max-w-[680px] gap-5 p-4 [overflow-anchor:none] ${surfaceDescriptor.kind === 'stage' ? 'content-start' : 'content-end'}`} ref={contentRef}>
              <MessageCardBody
                renderMessage={renderMessage}
                autoProjectPlans={surfaceDescriptor.kind === 'section'}
                {...((surfaceDescriptor.kind === 'stage' || surfaceDescriptor.kind === 'section') && transcriptScope === 'stage' && surfaceDescriptor.chainKey
                  ? { chainFilter: surfaceDescriptor.transcriptChainKeys ?? surfaceDescriptor.chainKey }
                  : {})}
                {...(emptyState ? { emptyState } : {})}
                error={threadError ?? messagesQuery.error ?? loadMoreMutation.error ?? retryMessageMutation.error}
                hasMore={Boolean(nextCursor)}
                isLoading={threadLoading || messagesQuery.isLoading}
                isLoadingMore={loadMoreMutation.isPending}
                messages={messages}
                {...(activeThread?.workflowId ? { workflowId: activeThread.workflowId } : {})}
                highlightedMessageId={highlightedMessageId}
                onLoadMore={() => {
                  if (!threadId || !nextCursor || loadMoreMutation.isPending) {
                    return
                  }
                  loadMoreMutation.mutate({ cursor: nextCursor, threadId })
                }}
                onRetry={threadError ? onThreadRetry : () => void messagesQuery.refetch()}
                onRetryAssistantMessage={retryMessageMutation.mutate}
                {...(planEpisodeId ? { planEpisodeId } : {})}
                {...(retryMessageMutation.isPending && retryMessageMutation.variables
                  ? { retryingMessageId: retryMessageMutation.variables }
                  : {})}
              />
              {transcriptFooter}
            </div>
          </div>
        </div>
        {!isAtBottom && messages.length > 0 ? (
          <Button
            aria-label={m.workflow_canvas_follow_latest()}
            className="absolute inset-x-0 bottom-3 z-10 mx-auto size-7 rounded-full border border-border bg-background p-0 text-muted-foreground shadow-floating transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-4"
            onClick={() => void scrollToBottom({ animation: 'smooth' })}
            size="icon-sm"
            type="button"
          >
            <ArrowDown aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div className={surfaceDescriptor.kind === 'stage'
        ? 'min-h-0 min-w-0 overflow-hidden border-t border-border p-3'
        : surfaceDescriptor.kind === 'node'
        ? 'min-w-0 overflow-hidden border-t border-border p-3'
        : 'min-w-0 overflow-hidden border-t border-border p-3'}>
        {composerBefore ? <div className="mb-2">{composerBefore}</div> : null}
        {composer ?? (composerDisabledText ? (
          <div className={surfaceDescriptor.kind === 'stage' ? 'px-3 py-2 text-center text-caption leading-5 text-muted-foreground' : 'grid h-full min-h-32 place-items-center rounded-md border border-dashed border-border px-6 text-center text-caption leading-5 text-muted-foreground'}>
            {composerDisabledText}
          </div>
        ) : (
          <AgentChatComposer
            embedded
            fixedChainKey={surfaceDescriptor.chainKey ?? fixedChainKey}
            {...(onSubmitted ? { onSubmitted } : {})}
            surface={surfaceDescriptor}
            threadId={threadId}
          />
        ))}
      </div>
    </section>
  )
}

function MessageCardBody({
  renderMessage,
  autoProjectPlans,
  chainFilter,
  emptyState,
  error,
  hasMore,
  isLoading,
  isLoadingMore,
  messages,
  highlightedMessageId,
  onLoadMore,
  onRetry,
  onRetryAssistantMessage,
  planEpisodeId,
  retryingMessageId,
  workflowId,
}: {
  renderMessage?: AgentMessageRenderer | undefined
  autoProjectPlans: boolean
  chainFilter?: ChainKey | readonly ChainKey[] | undefined
  error: Error | null
  hasMore: boolean
  emptyState?: ReactNode
  isLoading: boolean
  isLoadingMore: boolean
  messages: NonNullable<AgentChatMessageListCache['items']>
  highlightedMessageId?: string | undefined
  onLoadMore(): void
  onRetry(): void
  onRetryAssistantMessage(messageId: string): void
  planEpisodeId?: string | undefined
  retryingMessageId?: string
  workflowId?: string | undefined
}) {
  const m = useMessages()
  if (isLoading) {
    return (
      <div className="grid min-h-40 place-items-center text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
      </div>
    )
  }
  if (error && messages.length === 0) {
    return (
      <div className="grid min-h-40 place-items-center gap-2 text-center">
        <div className="max-w-64 text-xs font-medium text-destructive">
          {getErrorMessage(error, m.workflow_canvas_agent_message_failed())}
        </div>
        <Button onClick={onRetry} size="xs" type="button" variant="outline">
          <RefreshCw aria-hidden="true" className="size-3" />
          {m.workflow_canvas_agent_retry()}
        </Button>
      </div>
    )
  }
  if (messages.length === 0) {
    return emptyState ? (
      <div className="grid min-h-40 place-items-center">{emptyState}</div>
    ) : (
      <div className="grid min-h-40 place-items-center text-sm text-muted-foreground">
        {m.workflow_canvas_agent_empty()}
      </div>
    )
  }
  return (
    <div className="grid gap-2">
      {hasMore ? (
        <Button
          className="justify-self-center"
          disabled={isLoadingMore}
          onClick={onLoadMore}
          size="xs"
          type="button"
          variant="outline"
        >
          {isLoadingMore ? <Loader2 aria-hidden="true" className="size-3 animate-spin" /> : null}
          {m.workflow_canvas_agent_load_older()}
        </Button>
      ) : null}
      {error ? (
        <div className="rounded-md bg-destructive/8 px-2.5 py-2 text-xs text-destructive" role="alert">
          {getErrorMessage(error, m.workflow_canvas_agent_message_failed())}
        </div>
      ) : null}
      <AgentMessageList
        renderMessage={renderMessage}
        autoProjectPlans={autoProjectPlans}
        {...(chainFilter ? { chainFilter } : {})}
        messages={messages}
        highlightedMessageId={highlightedMessageId}
        onRetryAssistantMessage={onRetryAssistantMessage}
        {...(workflowId ? { workflowId } : {})}
        {...(planEpisodeId ? { planEpisodeId } : {})}
        {...(retryingMessageId ? { retryingMessageId } : {})}
      />
    </div>
  )
}
