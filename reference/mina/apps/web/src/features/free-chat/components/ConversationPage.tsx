import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, Layers, MessagesSquare, SquarePen } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { freeChatClient } from '../api/free-chat-client'
import { upsertLane, writeMessages } from '../api/use-free-chat'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { laneTitle } from '../domain/lane-label'
import { isGenerating } from '../domain/timeline'
import { CollectOutputDialog } from './CollectOutputDialog'
import { CompactionDialog } from './CompactionMarker'
import { ContextSettingsDialog } from './ContextSettingsDialog'
import { ConversationHeader } from './ConversationHeader'
import { ConversationProvider, useConversationController } from './conversation-context'
import { FreeChatComposer, type ComposerSubmission } from './FreeChatComposer'
import { LaneSwitcherPopover } from './LaneSwitcher'
import { MessageTimeline } from './MessageTimeline'
import { NewLaneDialog } from './NewLaneDialog'
import { OutlinePanel } from './OutlinePanel'
import { OutputsPanel } from './OutputsPanel'
import { PanelEmpty } from './PanelEmpty'

/** One open conversation: header, timeline, composer and the floating cards beside them. */
export function ConversationPage({ conversationId }: { conversationId: string }) {
  return <ConversationProvider key={conversationId} id={conversationId}>
    <ConversationView />
  </ConversationProvider>
}

function ConversationView() {
  const m = useMessages()
  const c = useConversationController()
  if (c.error && !c.conversation) return <div className="grid h-full place-items-center p-6">
    <PanelEmpty icon={<MessagesSquare />} title={m.free_chat_missing_title()} description={m.free_chat_missing_hint()}
      action={<Button asChild size="sm"><Link to="/chat"><SquarePen />{m.free_chat_new()}</Link></Button>} />
  </div>
  return <div className="flex h-full min-h-0 flex-col">
    <ConversationHeader />
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {c.loading ? <div className="grid flex-1 place-items-center"><Spinner className="size-5 text-muted-foreground" /></div> : <MessageTimeline />}
        <div className="flex-none px-4 pb-4 sm:px-6">
          <div className="mx-auto w-full max-w-3xl"><ConversationComposer /></div>
        </div>
      </div>
      {c.outputsOpen ? <OutputsPanel /> : c.outlineOpen ? <OutlinePanel /> : null}
    </div>
    {c.laneDraft ? <NewLaneDialog draft={c.laneDraft} /> : null}
    {c.collecting ? <CollectOutputDialog message={c.collecting.message} excerpt={c.collecting.excerpt} /> : null}
    {c.settingsOpen ? <ContextSettingsDialog /> : null}
    {c.compactionLaneId ? <CompactionDialog laneId={c.compactionLaneId} /> : null}
  </div>
}

function ConversationComposer() {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const lane = c.activeLane
  const generating = c.messages.findLast(message => message.role === 'assistant' && isGenerating(message))
  const filtered = c.viewLane && c.viewLane !== lane?.id ? c.laneById(c.viewLane) : undefined

  const submit = async ({ text, references, attachments }: ComposerSubmission) => {
    if (!lane) return
    if (c.viewLane && c.viewLane !== lane.id) c.setViewLane(undefined)
    c.revealLane(lane.id)
    const parts = [...(text ? [{ type: 'text' as const, text }] : []), ...attachments, ...references.map(reference => ({ type: 'output_ref' as const, outputId: reference.outputId }))]
    const message = await freeChatClient.messages.send(c.id, { laneId: lane.id, clientMessageId: crypto.randomUUID(), parts })
    writeMessages(client, c.id, [message])
  }
  const stop = generating ? () => {
    void freeChatClient.messages.cancel(c.id, generating.id).then(response => writeMessages(client, c.id, [response.item]))
      .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))
  } : undefined

  const preparing = lane?.status === 'preparing'
  const notice = preparing && lane
    ? <Notice>{m.free_chat_lane_preparing()} <Button size="xs" variant="link" className="h-auto p-0 text-xs"
      onClick={() => void freeChatClient.lanes.skipSummary(c.id, lane.id).then(item => upsertLane(client, c.id, item)).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))}>
      {m.free_chat_summary_skip()}</Button></Notice>
    : filtered && lane ? <Notice>{m.free_chat_send_to({ lane: laneTitle(lane, m.free_chat_lane_word()) })} <Button size="xs" variant="link" className="h-auto p-0 text-xs"
      onClick={() => c.activateLane(filtered.id)}>{m.free_chat_switch_to({ lane: laneTitle(filtered, m.free_chat_lane_word()) })}</Button></Notice> : undefined

  return <FreeChatComposer draftKey={c.id} threadId={c.id} projectId={c.conversation?.projectId} outputs={c.conversation?.outputs ?? []} running={c.running}
    {...(preparing ? { blocked: m.free_chat_lane_preparing() } : {})} placeholder={m.free_chat_placeholder()}
    notice={notice} onSubmit={submit} onStop={stop}
    leading={<>
      {lane ? <LaneSwitcherPopover side="top">
        <Button variant="ghost" size="sm" className="min-w-0 gap-1 px-2 text-foreground-secondary hover:text-foreground" aria-label={m.free_chat_lane_switch()}>
          <Layers aria-hidden="true" className="size-3.5" />
          <span className="max-w-44 truncate max-sm:max-w-28">{laneTitle(lane, m.free_chat_lane_word())}</span>
          <ChevronDown aria-hidden="true" className="size-3 opacity-70" />
        </Button>
      </LaneSwitcherPopover> : null}
      {/* The conversation's model, switched in place from the next reply on. */}
      {c.conversation ? <div className="min-w-0 max-sm:hidden">
        <LanguageModelSwitcher use="canvas" value={c.conversation.model} disabled={c.updateConversation.isPending}
          onChange={model => c.updateConversation.mutate({ model })} />
      </div> : null}
    </>} />
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="flex flex-wrap items-center gap-1 px-1 text-xs text-muted-foreground" role="status">{children}</p>
}
