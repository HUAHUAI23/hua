import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Paperclip, Square, X } from 'lucide-react'
import { CHAT_MESSAGE_TEXT_MAX_CHARS, type CreateChatMessagePartInput } from '@mina/contracts/modules/chat'
import { DOCUMENT_ACCEPT } from '@mina/contracts/modules/media/document-text'
import type { AgentFocus } from '@mina/contracts/modules/agent-kernel'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { AgentAttachmentChip } from '../../workflow-canvas/agent-chat/components/AgentAttachmentChip'
import { useChatDraftAttachments } from '../../workflow-canvas/agent-chat/components/use-chat-draft-attachments'

export type ComposerSelection = NonNullable<AgentFocus['selection']>[number]

export interface AgentComposerSubmission {
  text: string
  attachments: CreateChatMessagePartInput[]
}

const acceptedUploads = `image/*,video/*,${DOCUMENT_ACCEPT},text/*,application/json`

/**
 * The composer of an agent conversation: text, files and the things the person pointed at in
 * the workspace. Enter sends, Shift+Enter breaks the line, Esc stops a running reply.
 *
 * Documents are read in the context of a conversation. Before one exists (the agent's start
 * page), `ensureThread` opens it on the first attached file.
 */
export function SessionComposer({ imageInput, threadId, ensureThread, running, blocked, placeholder, leading, notice, selection = [], onRemoveSelection, onSubmit, onStop, autoFocus = false, roomy = false, text, onTextChange }: {
  imageInput?: React.RefObject<HTMLInputElement | null>
  threadId: string | undefined
  ensureThread?: () => Promise<void>
  running: boolean
  /** Why sending is not possible right now; the text stays editable. */
  blocked?: string | undefined
  placeholder: string
  leading?: ReactNode
  notice?: ReactNode
  selection?: readonly ComposerSelection[]
  onRemoveSelection?: (selection: ComposerSelection) => void
  /** Resolving `false` means nothing was sent (the person backed out), so the draft stays. */
  onSubmit(submission: AgentComposerSubmission): Promise<void | false>
  onStop?: (() => void) | undefined
  autoFocus?: boolean
  roomy?: boolean
  text: string
  onTextChange(text: string): void
}) {
  const m = useMessages()
  const attachments = useChatDraftAttachments(threadId)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState(false)
  const [waitingFiles, setWaitingFiles] = useState<File[]>()

  useEffect(() => { if (autoFocus) textarea.current?.focus() }, [autoFocus])
  // Pointing at something in the workspace is the start of a sentence about it: the cursor goes where it will be typed.
  const pointed = selection.length
  const previouslyPointed = useRef(pointed)
  useEffect(() => { if (pointed > previouslyPointed.current) textarea.current?.focus(); previouslyPointed.current = pointed }, [pointed])
  // Files picked before the conversation existed are attached once it does.
  useEffect(() => {
    if (!threadId || !waitingFiles) return
    attachments.attach(waitingFiles)
    setWaitingFiles(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- attach is recreated every render; the thread arriving is the trigger.
  }, [threadId, waitingFiles])

  const attach = (files: FileList | File[]) => {
    const list = Array.from(files)
    if (!list.length) return
    if (threadId || !ensureThread) { attachments.attach(list); return }
    setWaitingFiles(list)
    void ensureThread().catch(error => { setWaitingFiles(undefined); toast.error(getErrorMessage(error, m.agent_action_failed())) })
  }

  const submitting = useRef(false)
  const latestText = useRef(text)
  latestText.current = text
  // Keep an oversized paste editable. Native maxLength silently drops the rest of the clipboard.
  const tooLong = text.length > CHAT_MESSAGE_TEXT_MAX_CHARS
  const canSend = !tooLong && !running && !sending && !blocked && !attachments.blocked && !waitingFiles && (text.trim().length > 0 || attachments.parts.length > 0)
  const submit = async () => {
    if (!canSend || submitting.current) return
    submitting.current = true
    setSending(true)
    const submitted = new Set(attachments.attachments.map(item => item.id))
    try {
      if (await onSubmit({ text: text.trim(), attachments: attachments.parts }) === false) return
      if (latestText.current === text) onTextChange('')
      attachments.removeSubmitted(submitted)
    } catch (error) { toast.error(getErrorMessage(error, m.agent_send_failed())) } finally { submitting.current = false; setSending(false) }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return }
    if (event.key === 'Escape' && running && onStop) { event.preventDefault(); onStop(); return }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit() }
  }

  return <div className="grid gap-1.5" onDragOver={event => event.preventDefault()}
    onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); attach(event.dataTransfer.files) } }}>
    {notice}
    <div className="grid overflow-hidden rounded-md border border-input bg-background transition-shadow focus-within:ring-2 focus-within:ring-(--ring-soft)">
      {selection.length || attachments.attachments.length ? <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
        {selection.map(item => <span key={`${item.kind}:${item.id}`} className="inline-flex h-7 max-w-64 items-center gap-1 rounded-sm bg-muted pr-0.5 pl-2 text-xs text-foreground-secondary">
          <span className="truncate">{item.label ?? item.id}</span>
          {onRemoveSelection ? <Button aria-label={m.agent_selection_remove({ name: item.label ?? item.id })} size="icon-xs" variant="ghost" className="size-5 text-muted-foreground" onClick={() => onRemoveSelection(item)}><X /></Button> : null}
        </span>)}
        {attachments.attachments.map(item => <AgentAttachmentChip key={item.id} attachment={item} onRemove={() => attachments.remove(item.id)} onRetry={() => attachments.retry(item)} />)}
      </div> : null}
      <Textarea ref={textarea} value={text} rows={1} aria-invalid={tooLong} aria-label={m.agent_composer_label()} placeholder={placeholder}
        className={cn('max-h-60 resize-none rounded-none border-0 bg-transparent px-3.5 py-3 text-sm leading-6 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0', roomy ? 'min-h-28' : 'min-h-12')}
        onChange={event => onTextChange(event.target.value)} onKeyDown={onKeyDown}
        onPaste={event => { if (event.clipboardData.files.length) attach(event.clipboardData.files) }} />
      <div className="flex h-10 min-w-0 items-center gap-1 border-t border-border/70 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <input ref={fileInput} type="file" multiple accept={acceptedUploads} className="hidden"
            onChange={event => { if (event.target.files) attach(event.target.files); event.target.value = '' }} />
          {imageInput ? <input ref={imageInput} type="file" multiple accept="image/*" className="hidden"
            onChange={event => { if (event.target.files) attach(event.target.files); event.target.value = '' }} /> : null}
          <HoverTooltip label={m.agent_composer_attach()}><Button aria-label={m.agent_composer_attach()} size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={() => fileInput.current?.click()}><Paperclip /></Button></HoverTooltip>
          {leading}
        </div>
        {text.length > 0 && <span className={cn('shrink-0 text-xs tabular-nums', tooLong ? 'text-destructive' : 'text-muted-foreground')}>
          {text.length.toLocaleString()} / {CHAT_MESSAGE_TEXT_MAX_CHARS.toLocaleString()}
        </span>}
        {running && onStop
          ? <HoverTooltip label={m.agent_composer_stop()}><Button aria-label={m.agent_composer_stop()} size="icon-sm" onClick={onStop}><Square className="size-3 fill-current" /></Button></HoverTooltip>
          : <HoverTooltip label={blocked ?? m.agent_composer_send()}><span><Button aria-label={m.agent_composer_send()} size="icon-sm" disabled={!canSend} onClick={() => void submit()}><ArrowUp /></Button></span></HoverTooltip>}
      </div>
    </div>
    {tooLong && <p role="alert" className="text-xs text-destructive">{m.free_chat_message_too_long({ limit: CHAT_MESSAGE_TEXT_MAX_CHARS.toLocaleString() })}</p>}
  </div>
}
