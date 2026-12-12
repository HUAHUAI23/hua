import { memo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Copy, FilePlus2, FileText, Paperclip, Pencil, Quote, RefreshCw, ScrollText, Split, TriangleAlert } from 'lucide-react'
import type { ChatMessage, ChatMessagePart } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { ModelCallProgress, useModelProgressNow } from '../../../components/ai/ModelCallProgress'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { getChatErrorMessage } from '../../workflow-canvas/agent-chat/domain/chat-error-message'
import { useAgentRunTimelineStore } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'
import { freeChatClient } from '../api/free-chat-client'
import { writeMessages } from '../api/use-free-chat'
import { isGenerating, messageText, type ContextMark } from '../domain/timeline'
import { useConversationController } from './conversation-context'
import { MessageRunDetails } from './MessageRunDetails'

const actionClassName = 'size-7 text-muted-foreground hover:text-foreground'

/** One message of the timeline with its context mark and actions (docs/design/free-chat/04 §4.3). */
export const MessageItem = memo(function MessageItem({ message, mark, continued = false, highlighted, latest }: {
  message: ChatMessage
  mark: ContextMark
  /** The next message carries the same mark, so the rail runs on through the gap to it. */
  continued?: boolean
  highlighted: boolean
  latest: boolean
}) {
  return <article id={`free-chat-message-${message.id}`} data-role={message.role} data-order={message.orderIndex}
    className={cn('group/message relative scroll-mt-20 rounded-md transition-colors', highlighted && 'bg-accent')}>
    <ContextBar mark={mark} continued={continued} />
    {message.role === 'user' ? <UserTurn message={message} latest={latest} /> : <AssistantTurn message={message} latest={latest} />}
  </article>
})

/**
 * What the active lane takes from this message, as one quiet rail down the left edge: a run of
 * carried messages reads as one continuous line, and the tone says how much of it is carried.
 */
function ContextBar({ mark, continued }: { mark: ContextMark; continued: boolean }) {
  const m = useMessages()
  if (mark === 'own' || mark === 'none') return null
  const label = mark === 'turns' ? m.free_chat_mark_turns() : mark === 'reference' ? m.free_chat_mark_reference()
    : mark === 'summary' ? m.free_chat_mark_summary() : m.free_chat_mark_compacted()
  return <HoverTooltip label={label} side="left" className={cn('absolute top-0 -left-3 w-2 sm:-left-4', continued ? '-bottom-5' : 'bottom-0')}>
    <span aria-label={label} role="img" className={cn('absolute inset-y-0 left-0.5 w-0.5 rounded-full', {
      'bg-primary/45': mark === 'turns',
      'bg-primary/25': mark === 'reference',
      'bg-primary/15': mark === 'summary',
      'bg-border': mark === 'compacted',
    })} />
  </HoverTooltip>
}

function UserTurn({ message, latest }: { message: ChatMessage; latest: boolean }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const text = messageText(message)
  const lane = c.laneById(message.laneId)

  const startEdit = () => { setDraft(text); setEditing(true) }
  const submitEdit = async () => {
    const next = draft.trim()
    if (!next || pending) return
    if (!latest) {
      // An earlier question continues in a new lane carrying everything before it.
      c.openNewLane({ presetId: lane?.preset?.id ?? null, carry: { mode: 'inherit', sourceLaneId: message.laneId ?? '', untilOrder: Math.max(0, message.orderIndex - 1) },
        fromMessageId: message.id, message: next })
      setEditing(false)
      return
    }
    setPending(true)
    try {
      const refs = message.parts.flatMap(part => part.type === 'output_ref' ? [{ type: 'output_ref' as const, outputId: part.outputId }] : [])
      const updated = await freeChatClient.messages.edit(c.id, message.id, [{ type: 'text', text: next }, ...refs])
      writeMessages(client, c.id, [updated])
      setEditing(false)
    } catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) } finally { setPending(false) }
  }

  if (editing) return <div className="ml-auto grid w-full max-w-[85%] gap-2 rounded-md border border-input bg-background p-2 focus-within:ring-2 focus-within:ring-(--ring-soft)">
    <Textarea autoFocus value={draft} aria-label={m.free_chat_edit_label()} className="max-h-72 min-h-16 resize-none border-0 bg-transparent px-1.5 text-sm leading-7 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0"
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') setEditing(false)
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submitEdit()
      }} />
    <div className="flex items-center justify-between gap-2 px-1">
      <p className="text-xs text-muted-foreground">{latest ? m.free_chat_edit_latest_hint() : m.free_chat_edit_branch_hint()}</p>
      <div className="flex gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{m.common_cancel()}</Button>
        <Button size="sm" disabled={pending || !draft.trim()} onClick={() => void submitEdit()}>{latest ? m.free_chat_edit_send() : m.free_chat_edit_branch()}</Button>
      </div>
    </div>
  </div>

  return <div className="grid justify-items-end gap-1">
    <div className="max-w-[85%] min-w-0 rounded-md bg-muted px-3.5 py-2 text-sm leading-7 break-words whitespace-pre-wrap text-foreground">
      <PartList parts={message.parts} />
    </div>
    <Actions visible={latest}>
      <VersionPager message={message} />
      <ActionButton label={m.free_chat_copy()} onClick={() => void c.copy(message)}><Copy /></ActionButton>
      <ActionButton label={latest ? m.free_chat_edit() : m.free_chat_edit_in_lane()} disabled={c.running} onClick={startEdit}><Pencil /></ActionButton>
      <ActionButton label={m.free_chat_fork()} onClick={() => c.openNewLane({ presetId: lane?.preset?.id ?? null,
        carry: { mode: 'inherit', sourceLaneId: message.laneId ?? '', untilOrder: message.orderIndex + 1 }, fromMessageId: message.id })}><Split /></ActionButton>
    </Actions>
  </div>
}

function AssistantTurn({ message, latest }: { message: ChatMessage; latest: boolean }) {
  const m = useMessages()
  const c = useConversationController()
  const timeline = useAgentRunTimelineStore(state => state.timelineByMessageId[message.id])
  const generating = isGenerating(message)
  const now = useModelProgressNow(generating)
  const text = messageText(message)
  const error = message.parts.find((part): part is Extract<ChatMessagePart, { type: 'error' }> => part.type === 'error')
  const steps = timeline?.steps ?? []
  const contextStep = steps.find(step => step.stepId === 'context')
  const compactStep = steps.find(step => step.stepId === 'context.compact')
  const omitted = Number(contextStep?.data?.omittedTurns ?? 0)
  const llm = steps.filter(step => step.kind === 'llm' && step.state === 'running').at(-1)
  const lane = c.laneById(message.laneId)

  return <div className="grid min-w-0 gap-2">
    {compactStep?.state === 'running' ? <Notice icon={<Spinner className="size-3.5" />}>{m.free_chat_compacting({ count: Number(compactStep.data?.foldedTurns ?? 0) })}</Notice> : null}
    {compactStep?.state === 'failed' ? <Notice icon={<TriangleAlert className="size-3.5" />}>{m.free_chat_compact_failed({ count: omitted })}</Notice> : null}
    {omitted > 0 && compactStep?.state !== 'failed' ? <Notice icon={<ScrollText className="size-3.5" />} action={lane ? <Button size="xs" variant="link" className="h-auto p-0 text-xs"
      onClick={() => c.setSettingsOpen(true)}>{m.free_chat_omitted_action()}</Button> : null}>{m.free_chat_omitted({ count: omitted })}</Notice> : null}
    <MessageRunDetails message={message} />
    {text ? <ChatMarkdown text={text} streaming={generating} /> : null}
    {generating && !text ? <div className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner className="size-3.5" />
      {llm ? <ModelCallProgress data={llm.data} now={now} /> : <span>{m.free_chat_thinking()}</span>}</div> : null}
    {error ? <FailedAnswer message={message} error={error} latest={latest} /> : null}
    {!generating && !error ? <Actions visible={latest}>
      <VersionPager message={message} />
      <ActionButton label={m.free_chat_copy()} onClick={() => void c.copy(message)}><Copy /></ActionButton>
      {latest ? <RegenerateButton message={message} /> : null}
      <ActionButton label={m.free_chat_collect()} onClick={() => c.collect(message)}><FilePlus2 /></ActionButton>
      <ActionButton label={m.free_chat_quote()} onClick={() => c.quote(text)}><Quote /></ActionButton>
      <ActionButton label={m.free_chat_fork()} onClick={() => c.openNewLane({ presetId: lane?.preset?.id ?? null,
        carry: { mode: 'inherit', sourceLaneId: message.laneId ?? '', untilOrder: message.orderIndex }, fromMessageId: message.id })}><Split /></ActionButton>
    </Actions> : null}
  </div>
}

function FailedAnswer({ message, error, latest }: { message: ChatMessage; error: Extract<ChatMessagePart, { type: 'error' }>; latest: boolean }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const [pending, setPending] = useState(false)
  const retry = async () => {
    setPending(true)
    if (message.laneId) c.revealLane(message.laneId)
    try { writeMessages(client, c.id, [(await freeChatClient.messages.retry(c.id, message.id)).item]) }
    catch (cause) { toast.error(getErrorMessage(cause, m.free_chat_action_failed())) } finally { setPending(false) }
  }
  return <div className="grid gap-2 rounded-md border border-border px-3 py-2.5" role="alert">
    <p className="flex items-start gap-2 text-sm text-foreground"><TriangleAlert aria-hidden="true" className="mt-1 size-3.5 flex-none text-destructive" />{getChatErrorMessage(error, m)}</p>
    <div className="flex flex-wrap gap-1.5">
      {error.code === 'AI_CONTEXT_TOO_LARGE' ? <Button asChild size="sm" variant="outline"><Link to="/account/ai-credentials" target="_blank" rel="noopener noreferrer">{m.free_chat_context_settings_action()}</Link></Button> : null}
      {error.retryable && error.retryState !== 'retrying' ? <Button size="sm" variant="outline" disabled={pending} onClick={() => void retry()}><RefreshCw />{m.free_chat_retry()}</Button> : null}
      {latest ? <RegenerateButton message={message} label /> : null}
    </div>
  </div>
}

/** Regenerate directly; the composer already owns the model choice. */
function RegenerateButton({ message, label = false }: { message: ChatMessage; label?: boolean }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const [pending, setPending] = useState(false)
  const regenerate = async () => {
    if (pending || c.running) return
    if (message.laneId) c.revealLane(message.laneId)
    setPending(true)
    try { writeMessages(client, c.id, [await freeChatClient.messages.regenerate(c.id, message.id)]) }
    catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) }
    finally { setPending(false) }
  }
  const icon = pending ? <Spinner className="size-3.5" /> : <RefreshCw />
  return label ? <Button size="sm" variant="outline" disabled={pending || c.running} onClick={() => void regenerate()}>{icon}{m.free_chat_regenerate()}</Button>
    : <ActionButton label={m.free_chat_regenerate()} disabled={pending || c.running} onClick={() => void regenerate()}>{icon}</ActionButton>
}

/** `‹ 2/3 ›`: switch between kept versions of a regenerated answer or an edited question. */
function VersionPager({ message }: { message: ChatMessage }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const versions = message.versions
  if (!versions) return null
  const go = async (version: number) => {
    try { writeMessages(client, c.id, (await freeChatClient.messages.selectVersion(c.id, message.id, version)).items) }
    catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) }
  }
  return <div className="flex items-center text-xs text-muted-foreground tabular-nums" aria-label={m.free_chat_versions()}>
    <Button aria-label={m.free_chat_version_previous()} size="icon-xs" variant="ghost" disabled={versions.selected <= 1 || c.running} onClick={() => void go(versions.selected - 1)}><ChevronLeft /></Button>
    <span>{versions.selected}/{versions.count}</span>
    <Button aria-label={m.free_chat_version_next()} size="icon-xs" variant="ghost" disabled={versions.selected >= versions.count || c.running} onClick={() => void go(versions.selected + 1)}><ChevronRight /></Button>
  </div>
}

function PartList({ parts }: { parts: readonly ChatMessagePart[] }) {
  const m = useMessages()
  const c = useConversationController()
  const refs = parts.filter(part => part.type === 'output_ref')
  const media = parts.filter(part => part.type === 'image' || part.type === 'file')
  return <>
    {refs.length || media.length ? <span className="mb-1.5 flex flex-wrap gap-1.5 whitespace-normal">
      {refs.map(part => part.type === 'output_ref' ? <Button key={part.outputId} type="button" onClick={() => c.openOutputs(part.outputId)}
        variant="ghost" className="inline-flex h-6 max-w-56 items-center gap-1 rounded-sm bg-background px-1.5 text-xs text-foreground-secondary hover:bg-accent" title={m.free_chat_ref_title({ name: part.name, revision: part.revision })}>
        <FileText aria-hidden="true" className="size-3" /><span className="truncate">{part.name}</span>
      </Button> : null)}
      {media.map(part => part.type === 'image'
        ? <span key={part.mediaObjectId} className="size-14 overflow-hidden rounded-sm bg-background"><MediaImage alt={part.alt ?? ''} className="size-full object-cover" source={{ type: 'media', media: { mediaObjectId: part.mediaObjectId, url: `mina://media/${part.mediaObjectId}` } }} /></span>
        : part.type === 'file' ? <span key={part.mediaObjectId} className="inline-flex h-6 max-w-56 items-center gap-1 rounded-sm bg-background px-1.5 text-xs text-foreground-secondary"><Paperclip aria-hidden="true" className="size-3" /><span className="truncate">{part.name}</span></span> : null)}
    </span> : null}
    {parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')}
  </>
}

function Actions({ children, visible }: { children: ReactNode; visible: boolean }) {
  return <div className={cn('flex flex-wrap items-center gap-0.5 transition-opacity', visible ? 'opacity-100' : 'opacity-100 sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100')}>{children}</div>
}

function ActionButton({ label, onClick, children, disabled = false }: { label: string; onClick(): void; children: ReactNode; disabled?: boolean }) {
  return <HoverTooltip label={label} side="bottom">
    <Button aria-label={label} size="icon-sm" variant="ghost" disabled={disabled} className={actionClassName} onClick={onClick}>{children}</Button>
  </HoverTooltip>
}

function Notice({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return <p className="flex items-center gap-1.5 text-xs leading-5 text-muted-foreground"><span aria-hidden="true" className="flex-none">{icon}</span><span>{children}</span>{action}</p>
}
