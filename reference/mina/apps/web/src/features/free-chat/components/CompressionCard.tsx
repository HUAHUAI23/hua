import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Copy, Pencil, RefreshCw, Sparkles, Square, FilePlus2, Undo2 } from 'lucide-react'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { CarryCompression as Compression } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { useModelPreferences } from '../../language-models/hooks/use-language-models'
import { getChatErrorMessage } from '../../workflow-canvas/agent-chat/domain/chat-error-message'
import { freeChatClient } from '../api/free-chat-client'
import { upsertLane, writeMessages } from '../api/use-free-chat'
import { isGenerating, messageText } from '../domain/timeline'
import { useConversationController } from './conversation-context'
import { CompressionFields } from './NewLaneDialog'

/**
 * A compression run as one card (docs/design/free-chat/04 §4.4): the request line, the summary
 * streaming in, and — before the lane's first message — regenerate, edit or carry verbatim instead.
 */
export function CompressionCard({ request, summary }: { request: ChatMessage; summary: ChatMessage | undefined }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const part = request.parts[0]
  const lane = c.laneById(request.laneId)
  const [open, setOpen] = useState(true)
  const [dialog, setDialog] = useState<'edit' | 'regenerate'>()
  const [pending, setPending] = useState(false)
  if (part?.type !== 'compress_request') return null
  const generating = summary ? isGenerating(summary) : true
  const text = summary ? messageText(summary) : ''
  const error = summary?.parts.find(item => item.type === 'error')
  const laneSpoke = c.messages.some(message => message.laneId === request.laneId && message.role === 'user' && message.parts[0]?.type !== 'compress_request')
  const editable = part.purpose === 'lane_summary' && !laneSpoke && !generating

  const act = async (run: () => Promise<unknown>) => {
    setPending(true)
    try { await run() } catch (cause) { toast.error(getErrorMessage(cause, m.free_chat_action_failed())) } finally { setPending(false) }
  }

  return <section className="grid gap-2 rounded-md border border-border bg-background" aria-label={m.free_chat_summary_card()}>
    <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}
      className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-t-md px-3 text-left text-xs text-muted-foreground hover:bg-accent">
      {open ? <ChevronDown aria-hidden="true" className="size-3.5 flex-none" /> : <ChevronRight aria-hidden="true" className="size-3.5 flex-none" />}
      <Sparkles aria-hidden="true" className="size-3.5 flex-none" />
      <span className="min-w-0 truncate font-medium text-foreground">{part.purpose === 'manual' ? m.free_chat_summary_manual() : m.free_chat_summary_card()}</span>
      <span className="min-w-0 truncate">{m.free_chat_summary_source({ source: part.sourceLabel, count: part.turns })}</span>
      <span className="ml-auto flex flex-none items-center gap-1.5">
        {generating && !error ? <><Spinner className="size-3.5" />{m.free_chat_summary_running()}</> : null}
        {!generating && !error && laneSpoke && part.purpose === 'lane_summary' ? m.free_chat_summary_fixed() : null}
        {summary?.versions ? <span className="tabular-nums">v{summary.versions.selected}</span> : null}
      </span>
    </button>
    {open ? <div className="grid gap-3 px-4 pb-3">
      {text ? <ChatMarkdown text={text} streaming={generating} className="text-foreground-secondary" /> : null}
      {error?.type === 'error' ? <p className="text-sm text-destructive" role="alert">{getChatErrorMessage(error, m)}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {generating && summary ? <Button size="sm" variant="outline" disabled={pending}
          onClick={() => void act(async () => writeMessages(client, c.id, [(await freeChatClient.messages.cancel(c.id, summary.id)).item]))}><Square />{m.free_chat_stop()}</Button> : null}
        {editable && lane ? <>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setDialog('regenerate')}><RefreshCw />{m.free_chat_regenerate()}</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setDialog('edit')}><Pencil />{m.free_chat_edit()}</Button>
        </> : null}
        {lane && part.purpose === 'lane_summary' && !laneSpoke && (generating || error) ? <Button size="sm" variant="ghost" disabled={pending}
          onClick={() => void act(async () => upsertLane(client, c.id, await freeChatClient.lanes.skipSummary(c.id, lane.id)))}><Undo2 />{m.free_chat_summary_skip()}</Button> : null}
        {!generating && text ? <>
          <Button size="sm" variant="ghost" onClick={() => void c.copy(summary!)}><Copy />{m.free_chat_copy()}</Button>
          <Button size="sm" variant="ghost" onClick={() => c.collect(summary!)}><FilePlus2 />{m.free_chat_collect()}</Button>
        </> : null}
      </div>
    </div> : null}
    {dialog === 'edit' && lane ? <EditSummaryDialog initial={text} onClose={() => setDialog(undefined)}
      onSave={async value => upsertLane(client, c.id, await freeChatClient.lanes.editSummary(c.id, lane.id, value))} /> : null}
    {dialog === 'regenerate' && lane ? <RegenerateSummaryDialog initial={{ keepRecentTurns: 0, detail: part.detail, ...(part.focus ? { focus: part.focus } : {}) }}
      onClose={() => setDialog(undefined)}
      onSubmit={async value => { await freeChatClient.lanes.regenerateSummary(c.id, lane.id, { detail: value.detail, focus: value.focus ?? '', ...(value.model ? { model: value.model } : {}) }) }} /> : null}
  </section>
}

export function EditSummaryDialog({ initial, onClose, onSave, title }: { initial: string; onClose(): void; onSave(value: string): Promise<unknown>; title?: string }) {
  const m = useMessages()
  const [value, setValue] = useState(initial)
  const [pending, setPending] = useState(false)
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent closeLabel={m.common_cancel()} className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{title ?? m.free_chat_summary_edit_title()}</DialogTitle>
        <DialogDescription>{m.free_chat_summary_edit_hint()}</DialogDescription>
      </DialogHeader>
      <Textarea value={value} onChange={event => setValue(event.target.value)} aria-label={m.free_chat_summary_card()}
        className="h-[min(28rem,60dvh)] resize-none overflow-y-auto text-sm leading-6 [field-sizing:fixed]" />
      <DialogFooter>
        <Button variant="ghost" disabled={pending} onClick={onClose}>{m.common_cancel()}</Button>
        <Button disabled={pending || !value.trim()} onClick={() => {
          setPending(true)
          void onSave(value.trim()).then(onClose).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))).finally(() => setPending(false))
        }}>{m.common_save()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function RegenerateSummaryDialog({ initial, onClose, onSubmit }: { initial: Compression; onClose(): void; onSubmit(value: Compression): Promise<unknown> }) {
  const m = useMessages()
  const models = useModelPreferences({})
  const [value, setValue] = useState<Compression>(initial)
  const [pending, setPending] = useState(false)
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent closeLabel={m.common_cancel()} className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{m.free_chat_summary_regenerate_title()}</DialogTitle>
        <DialogDescription>{m.free_chat_summary_regenerate_hint()}</DialogDescription>
      </DialogHeader>
      <CompressionFields value={value} onChange={setValue} models={models.data} keepRecent={false} />
      <DialogFooter>
        <Button variant="ghost" disabled={pending} onClick={onClose}>{m.common_cancel()}</Button>
        <Button disabled={pending} onClick={() => {
          setPending(true)
          void onSubmit(value).then(onClose).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))).finally(() => setPending(false))
        }}>{m.free_chat_regenerate()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
