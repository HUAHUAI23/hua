import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { FreeChatConversation, FreeChatLane, FreeChatOutputSummary, LaneCarryInput } from '@mina/contracts/modules/free-chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { copyTextToClipboard } from '../../chat-core/domain/clipboard'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { upsertLane, useConversation, useConversationMessages, useConversationUpdate } from '../api/use-free-chat'
import { useConversationEvents } from '../api/use-free-chat-events'
import { useComposerStore } from '../domain/composer-store'
import { isGenerating, messageText } from '../domain/timeline'
import { parseTimelineViews, timelineStorageKey, type LaneTimelineViews } from '../domain/timeline-state'

/** What opens the new-lane dialog: a preset (or none) and, for forks and edits, the message it continues from. */
export interface LaneDraft {
  presetId: string | null
  carry?: LaneCarryInput
  fromMessageId?: string
  /** “Edit in a new lane”: sent as the new lane's first message. */
  message?: string
}

export interface ConversationController {
  id: string
  conversation: FreeChatConversation | undefined
  messages: ChatMessage[]
  loading: boolean
  error: unknown
  hasOlder: boolean
  loadingOlder: boolean
  loadOlder(): Promise<boolean>
  lanes: FreeChatLane[]
  activeLane: FreeChatLane | undefined
  laneById(id: string | undefined): FreeChatLane | undefined
  /** A reply or compression is generating in this conversation. */
  running: boolean
  /** Lane filter of the timeline; undefined shows every lane. */
  viewLane: string | undefined
  setViewLane(id: string | undefined): void
  activateLane(id: string): void
  timelineViews: LaneTimelineViews
  setLaneOpen(laneId: string, open: boolean, seenAnswer?: string): void
  revealLane(laneId: string): void
  timelineReveal: { laneId: string; sequence: number } | undefined
  laneDraft: LaneDraft | undefined
  openNewLane(draft: LaneDraft): void
  closeNewLane(): void
  collecting: { message: ChatMessage; excerpt?: string } | undefined
  collect(message: ChatMessage, excerpt?: string): void
  closeCollect(): void
  /** The floating card beside the timeline: one at a time, outputs or outline. */
  outputsOpen: boolean
  openOutputs(outputId?: string): void
  closeOutputs(): void
  selectedOutputId: string | undefined
  outlineOpen: boolean
  toggleOutline(): void
  settingsOpen: boolean
  setSettingsOpen(open: boolean): void
  compactionLaneId: string | undefined
  showCompaction(laneId: string | undefined): void
  copy(message: ChatMessage): Promise<void>
  quote(text: string): void
  /** Add an output to the composer; one with a `conversationTitle` lives in another conversation. */
  reference(output: Pick<FreeChatOutputSummary, 'id' | 'name' | 'preview' | 'charCount'> & { conversationTitle?: string | undefined }): void
  jumpTo(messageId: string): void
  registerJump(handler: (messageId: string) => void): void
  updateConversation: ReturnType<typeof useConversationUpdate>
}

const Context = createContext<ConversationController | undefined>(undefined)

export const useConversationController = (): ConversationController => {
  const value = useContext(Context)
  if (!value) throw new Error('useConversationController needs a ConversationProvider.')
  return value
}

/** State and actions of one open conversation, shared by its header, timeline, composer and panels. */
export function ConversationProvider({ id, children }: { id: string; children: ReactNode }) {
  const m = useMessages()
  const client = useQueryClient()
  const conversation = useConversation(id)
  const messages = useConversationMessages(id)
  useConversationEvents(id)
  const updateConversation = useConversationUpdate(id)
  const composer = useComposerStore()
  const [viewLane, setViewLane] = useState<string | undefined>()
  const [timelineViews, setTimelineViews] = useState<LaneTimelineViews>(() => {
    try { return parseTimelineViews(localStorage.getItem(timelineStorageKey(id))) } catch { return {} }
  })
  const [timelineReveal, setTimelineReveal] = useState<{ laneId: string; sequence: number }>()
  const setLaneOpen = useCallback((laneId: string, open: boolean, seenAnswer?: string) => setTimelineViews(current => {
    const next = { ...current, [laneId]: { open, ...(seenAnswer !== undefined ? { seenAnswer } : {}) } }
    return next
  }), [])
  useEffect(() => {
    try { localStorage.setItem(timelineStorageKey(id), JSON.stringify(timelineViews)) } catch { /* folding remains available without storage */ }
  }, [id, timelineViews])
  const revealLane = useCallback((laneId: string) => {
    setLaneOpen(laneId, true)
    setTimelineReveal(current => ({ laneId, sequence: (current?.sequence ?? 0) + 1 }))
  }, [setLaneOpen])
  const [laneDraft, setLaneDraft] = useState<LaneDraft>()
  const [collecting, setCollecting] = useState<{ message: ChatMessage; excerpt?: string }>()
  const [panel, setPanel] = useState<{ kind: 'outputs' | 'outline'; selected?: string }>()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [compactionLaneId, setCompactionLaneId] = useState<string>()
  const jump = useRef<(messageId: string) => void>(() => undefined)

  const items = messages.data?.items ?? []
  const running = items.some(item => item.role === 'assistant' && isGenerating(item))
  const lanes = conversation.data?.lanes ?? []
  const activeLane = lanes.find(lane => lane.id === conversation.data?.activeLaneId) ?? lanes.at(-1)
  const previousLane = useRef<string | undefined>(undefined)
  useEffect(() => {
    const next = activeLane?.id
    if (next && previousLane.current && next !== previousLane.current) revealLane(next)
    previousLane.current = next
  }, [activeLane?.id, revealLane])

  // Opening a conversation, and every answer that lands while it is open, counts as read.
  const lastSettled = items.findLast(item => item.role === 'assistant' && !isGenerating(item))?.id
  const markRead = updateConversation.mutate
  useEffect(() => {
    if (!conversation.data) return
    if (conversation.data.unread || lastSettled) markRead({ read: true })
  // Once per arrival: the conversation itself changes on every read.
  }, [id, lastSettled, Boolean(conversation.data)])

  const value = useMemo<ConversationController>(() => ({
    id,
    conversation: conversation.data,
    messages: items,
    loading: conversation.isLoading || messages.isLoading,
    error: conversation.error ?? messages.error,
    hasOlder: messages.hasOlder,
    loadingOlder: messages.loadingOlder,
    loadOlder: messages.loadOlder,
    lanes,
    activeLane,
    laneById: laneId => lanes.find(lane => lane.id === laneId),
    running,
    viewLane,
    setViewLane,
    timelineViews,
    timelineReveal,
    setLaneOpen,
    revealLane,
    activateLane: laneId => {
      revealLane(laneId)
      client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(id), current => current ? { ...current, activeLaneId: laneId } : current)
      void freeChatClient.lanes.activate(id, laneId).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))
    },
    laneDraft,
    openNewLane: setLaneDraft,
    closeNewLane: () => setLaneDraft(undefined),
    collecting,
    collect: (message, excerpt) => setCollecting({ message, ...(excerpt ? { excerpt } : {}) }),
    closeCollect: () => setCollecting(undefined),
    outputsOpen: panel?.kind === 'outputs',
    selectedOutputId: panel?.kind === 'outputs' ? panel.selected : undefined,
    openOutputs: outputId => setPanel({ kind: 'outputs', ...(outputId ? { selected: outputId } : {}) }),
    closeOutputs: () => setPanel(current => current?.kind === 'outputs' ? undefined : current),
    outlineOpen: panel?.kind === 'outline',
    toggleOutline: () => setPanel(current => current?.kind === 'outline' ? undefined : { kind: 'outline' }),
    settingsOpen,
    setSettingsOpen,
    compactionLaneId,
    showCompaction: setCompactionLaneId,
    copy: async message => {
      try { await copyTextToClipboard(messageText(message)); toast.success(m.free_chat_copied()) }
      catch { toast.error(m.free_chat_copy_failed()) }
    },
    quote: text => composer.insert(id, text.split('\n').map(line => `> ${line}`).join('\n') + '\n\n'),
    reference: output => composer.addReference(id, { outputId: output.id, name: output.name, preview: output.preview, charCount: output.charCount,
      ...(output.conversationTitle ? { conversationTitle: output.conversationTitle } : {}) }),
    jumpTo: messageId => jump.current(messageId),
    registerJump: handler => { jump.current = handler },
    updateConversation,
  }), [activeLane, client, collecting, compactionLaneId, composer, conversation.data, conversation.error, conversation.isLoading, id, items, laneDraft, lanes, m,
    messages.error, messages.hasOlder, messages.isLoading, messages.loadOlder, messages.loadingOlder, panel, running, settingsOpen,
    updateConversation, viewLane, timelineViews, timelineReveal, setLaneOpen, revealLane])

  return <Context.Provider value={value}>{children}</Context.Provider>
}

/** Keeps the lane in the page cache current after a lane write. */
export const useLaneWrite = () => {
  const client = useQueryClient()
  return (conversationId: string, lane: FreeChatLane) => upsertLane(client, conversationId, lane)
}
