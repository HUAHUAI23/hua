import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, AtSign, FileText, Paperclip, Square, X } from 'lucide-react'
import { CHAT_MESSAGE_TEXT_MAX_CHARS, type CreateChatMessagePartInput } from '@mina/contracts/modules/chat'
import { DOCUMENT_ACCEPT } from '@mina/contracts/modules/media/document-text'
import { FREE_CHAT_LIMITS, type FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { AgentAttachmentChip } from '../../workflow-canvas/agent-chat/components/AgentAttachmentChip'
import { useChatDraftAttachments } from '../../workflow-canvas/agent-chat/components/use-chat-draft-attachments'
import { useAccountOutputs } from '../api/use-free-chat'
import { useComposerStore, useDraft, type ComposerReference } from '../domain/composer-store'
import { formatTokens } from '../domain/format'
import { activeMention, mentionOptions, referenceTokens, removeMention, type MentionOption } from '../domain/mention'
import { isFreeChatMessageTooLongError } from '../domain/message-errors'

export interface ComposerSubmission {
  text: string
  references: ComposerReference[]
  attachments: CreateChatMessagePartInput[]
}

const acceptedUploads = `image/*,${DOCUMENT_ACCEPT},text/*,application/json`

/**
 * The composer (docs/design/free-chat/04 §4.5): text, attachments and `@` references to outputs —
 * this conversation's, or any other conversation's (taken in as a copy on send). Enter sends,
 * Shift+Enter breaks the line, `@` picks an output, Esc stops a running reply.
 */
export function FreeChatComposer({ draftKey, threadId, projectId, outputs, running, blocked, placeholder, leading, notice, onSubmit, onStop, autoFocus = false, allowAttachments = true, roomy = false }: {
  draftKey: string
  threadId: string | undefined
  /** The project the conversation is in; its outputs are offered right after this conversation's. */
  projectId?: string | undefined
  outputs: readonly FreeChatOutputSummary[]
  running: boolean
  /** Sending is not possible right now (a lane still preparing); the text stays editable. */
  blocked?: string | undefined
  placeholder: string
  leading: ReactNode
  notice?: ReactNode
  onSubmit(submission: ComposerSubmission): Promise<void>
  onStop?: (() => void) | undefined
  autoFocus?: boolean
  /** Documents are read in the context of a conversation; a not-yet-created one takes text only. */
  allowAttachments?: boolean
  /** A taller writing area, for the first message of a new conversation. */
  roomy?: boolean
}) {
  const m = useMessages()
  const draft = useDraft(draftKey)
  const store = useComposerStore()
  const attachments = useChatDraftAttachments(threadId)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [caret, setCaret] = useState(0)
  const [pickerIndex, setPickerIndex] = useState(0)
  const [pickerDismissed, setPickerDismissed] = useState(false)
  const [sending, setSending] = useState(false)

  const mention = activeMention(draft.text, caret)
  const foreign = useAccountOutputs(mention?.query ?? '', threadId, Boolean(mention) && !pickerDismissed, 6, projectId)
  const candidates = useMemo(() => mention ? mentionOptions(outputs, foreign.data ?? [], draft.references, mention.query, 8, projectId) : [],
    [draft.references, foreign.data, mention, outputs, projectId])
  // A typed `@word` that matches nothing is ordinary text; a bare `@` always answers.
  const pickerOpen = Boolean(mention) && !pickerDismissed && (candidates.length > 0 || !mention?.query)
  const grouped = candidates.some(option => option.kind !== 'local')
  const groupLabel = { local: m.free_chat_mention_here(), project: m.free_chat_mention_project(), foreign: m.free_chat_mention_other() }

  useEffect(() => { setPickerIndex(0); setPickerDismissed(false) }, [mention?.start, mention?.query])
  useEffect(() => { if (draft.focus || autoFocus) textarea.current?.focus() }, [draft.focus, autoFocus])

  const refTokens = draft.references.reduce((total, reference) => {
    const local = outputs.find(output => output.id === reference.outputId)
    return total + referenceTokens(reference.preview ?? local?.preview ?? '', reference.charCount ?? local?.charCount ?? 0)
  }, 0)
  const canSend = !running && !sending && !blocked && !attachments.blocked && (draft.text.trim().length > 0 || draft.references.length > 0 || attachments.parts.length > 0)

  const pick = ({ kind, output }: MentionOption) => {
    if (draft.references.length >= FREE_CHAT_LIMITS.refsPerMessage) { toast.error(m.free_chat_refs_limit({ count: FREE_CHAT_LIMITS.refsPerMessage })); return }
    if (mention) store.setText(draftKey, removeMention(draft.text, mention))
    store.addReference(draftKey, { outputId: output.id, name: output.name, preview: output.preview, charCount: output.charCount,
      ...(kind !== 'local' ? { conversationTitle: output.conversationTitle ?? m.free_chat_untitled() } : {}) })
  }

  const submit = async () => {
    if (!canSend) return
    setSending(true)
    const submitted = new Set(attachments.attachments.map(item => item.id))
    try {
      await onSubmit({ text: draft.text.trim(), references: draft.references, attachments: attachments.parts })
      store.clear(draftKey)
      attachments.removeSubmitted(submitted)
    } catch (error) {
      const message = isFreeChatMessageTooLongError(error)
        ? m.free_chat_message_too_long({ limit: CHAT_MESSAGE_TEXT_MAX_CHARS.toLocaleString() })
        : getErrorMessage(error, m.free_chat_send_failed())
      toast.error(message, error instanceof ApiClientError && error.code === 'FREE_CHAT_CONTEXT_TOO_LARGE'
        ? { action: { label: m.free_chat_context_settings_action(), onClick: () => { window.open('/account/ai-credentials', '_blank', 'noopener,noreferrer') } } } : undefined)
    } finally { setSending(false) }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (pickerOpen && candidates.length) {
      if (event.key === 'ArrowDown') { event.preventDefault(); setPickerIndex(index => (index + 1) % candidates.length); return }
      if (event.key === 'ArrowUp') { event.preventDefault(); setPickerIndex(index => (index - 1 + candidates.length) % candidates.length); return }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); pick(candidates[Math.min(pickerIndex, candidates.length - 1)]!); return }
      if (event.key === 'Escape') { event.preventDefault(); setPickerDismissed(true); return }
    }
    if (event.key === 'Escape' && running && onStop) { event.preventDefault(); onStop(); return }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit() }
  }

  return <div className="relative grid gap-1.5" onDragOver={event => event.preventDefault()}
    onDrop={event => { if (allowAttachments && event.dataTransfer.files.length) { event.preventDefault(); attachments.attach(event.dataTransfer.files) } }}>
    {pickerOpen ? <div role="listbox" aria-label={m.free_chat_mention_label()}
      className="absolute bottom-full left-0 z-20 mb-2 max-h-80 w-80 max-w-full overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-floating">
      {!grouped ? <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
        {candidates.length ? m.free_chat_mention_title() : foreign.isPending ? <Spinner className="size-3.5" /> : m.free_chat_mention_empty()}
      </p> : null}
      {candidates.map((option, index) => <div key={option.output.id}>
        {grouped && option.kind !== candidates[index - 1]?.kind ? <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
          {groupLabel[option.kind]}
        </p> : null}
        <button type="button" role="option" aria-selected={index === pickerIndex}
          onMouseDown={event => { event.preventDefault(); pick(option) }} onMouseEnter={() => setPickerIndex(index)}
          className={cn('flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm', index === pickerIndex && 'bg-accent')}>
          <FileText aria-hidden="true" className="size-3.5 flex-none text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{option.output.name}</span>
          <span className="max-w-32 flex-none truncate text-xs text-muted-foreground tabular-nums">
            {option.kind !== 'local' ? option.output.conversationTitle ?? m.free_chat_untitled() : m.free_chat_chars({ count: option.output.charCount })}
          </span>
        </button>
      </div>)}
    </div> : null}
    {notice}
    <div className={cn('grid overflow-hidden rounded-md border border-input bg-background transition-shadow focus-within:ring-2 focus-within:ring-(--ring-soft)')}>
      {draft.references.length || attachments.attachments.length ? <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
        {draft.references.map(reference => <span key={reference.outputId} className="inline-flex h-7 max-w-72 items-center gap-1 rounded-sm bg-muted pr-0.5 pl-2 text-xs text-foreground-secondary">
          <FileText aria-hidden="true" className="size-3 flex-none" /><span className="truncate">{reference.name}</span>
          {reference.conversationTitle ? <HoverTooltip label={m.free_chat_ref_foreign_hint({ conversation: reference.conversationTitle })}>
            <span className="max-w-28 flex-none truncate text-muted-foreground">· {reference.conversationTitle}</span>
          </HoverTooltip> : null}
          <Button aria-label={m.free_chat_ref_remove({ name: reference.name })} size="icon-xs" variant="ghost" className="size-5 text-muted-foreground" onClick={() => store.removeReference(draftKey, reference.outputId)}><X /></Button>
        </span>)}
        {attachments.attachments.map(item => <AgentAttachmentChip key={item.id} attachment={item} onRemove={() => attachments.remove(item.id)} onRetry={() => attachments.retry(item)} />)}
      </div> : null}
      <Textarea ref={textarea} value={draft.text} rows={1} aria-label={m.free_chat_input_label()} placeholder={placeholder}
        className={cn('max-h-60 resize-none rounded-none border-0 bg-transparent px-3.5 py-3 text-sm leading-6 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0', roomy ? 'min-h-24' : 'min-h-12')}
        onChange={event => { store.setText(draftKey, event.target.value); setCaret(event.target.selectionStart) }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onPaste={event => { if (allowAttachments && event.clipboardData.files.length) attachments.attach(event.clipboardData.files) }} />
      <div className="flex h-10 min-w-0 items-center gap-1 border-t border-border/70 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          {leading}
          <input ref={fileInput} type="file" multiple accept={acceptedUploads} className="hidden"
            onChange={event => { if (event.target.files) attachments.attach(event.target.files); event.target.value = '' }} />
          {allowAttachments ? <HoverTooltip label={m.free_chat_attach()}><Button aria-label={m.free_chat_attach()} size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={() => fileInput.current?.click()}><Paperclip /></Button></HoverTooltip> : null}
          <HoverTooltip label={m.free_chat_mention_button()}><Button aria-label={m.free_chat_mention_button()} size="icon-sm" variant="ghost" className="text-muted-foreground"
            onClick={() => { const at = draft.text.length; store.setText(draftKey, `${draft.text}${draft.text && !/\s$/.test(draft.text) ? ' ' : ''}@`); setCaret(at + 2); textarea.current?.focus() }}><AtSign /></Button></HoverTooltip>
        </div>
        {draft.references.length ? <span className="flex-none text-xs text-muted-foreground tabular-nums max-sm:hidden">{m.free_chat_ref_tokens({ tokens: formatTokens(refTokens) })}</span> : null}
        {running && onStop
          ? <HoverTooltip label={m.free_chat_stop_hint()}><Button aria-label={m.free_chat_stop()} size="icon-sm" onClick={onStop}><Square className="size-3 fill-current" /></Button></HoverTooltip>
          : <HoverTooltip label={blocked ?? m.free_chat_send_hint()}><span><Button aria-label={m.free_chat_send()} size="icon-sm" disabled={!canSend} onClick={() => void submit()}><ArrowUp /></Button></span></HoverTooltip>}
      </div>
    </div>
  </div>
}
