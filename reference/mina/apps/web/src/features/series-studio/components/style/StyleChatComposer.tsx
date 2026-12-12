import { useRef, useState } from 'react'
import { ArrowUp, Library, Loader2, Paperclip } from 'lucide-react'
import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import { Textarea } from '@mina/ui/components/textarea'
import { Button } from '@mina/ui/components/button'
import { StageActionError } from '../StageActionError'
import { useMessages } from '../../../../app/i18n-provider'
import { GlobalAssetPicker } from '../../../assets/components/GlobalAssetPicker'
import { AgentAttachmentChip } from '../../../workflow-canvas/agent-chat/components/AgentAttachmentChip'
import { useChatDraftAttachments } from '../../../workflow-canvas/agent-chat/components/use-chat-draft-attachments'

export function StyleChatComposer({ disabled, allowAttachments = false, onSend }: { disabled: boolean; allowAttachments?: boolean; onSend(text: string, attachments?: CreateChatMessageInput['parts']): Promise<void> }) {
  const m = useMessages()
  const [text, setText] = useState(''), [pending, setPending] = useState(false), [error, setError] = useState<unknown>()
  const [libraryOpen, setLibraryOpen] = useState(false)
  const files = useChatDraftAttachments()
  const { attachments, parts: attachmentParts, uploading } = files
  const fileInput = useRef<HTMLInputElement>(null)
  const textInput = useRef<HTMLTextAreaElement>(null)
  const attach = (input: FileList) => {
    if (!allowAttachments || disabled || pending) return
    files.attach(input)
  }
  const canSend = !disabled && !pending && !uploading && !files.blocked && Boolean(text.trim() || attachmentParts.length)
  const submit = async () => {
    if (!canSend) return
    const submitted = text, submittedIds = new Set(attachments.filter(item => item.status === 'ready').map(item => item.id))
    setPending(true); setError(undefined)
    try { await onSend(submitted.trim(), attachmentParts); setText(current => current === submitted ? '' : current); files.removeSubmitted(submittedIds) } catch (error) { setError(error) } finally { setPending(false) }
  }
  return <><div className="flex min-h-0 min-w-0 flex-none flex-col overflow-hidden rounded-md border border-border focus-within:ring-2 focus-within:ring-primary/20" onDragOver={event => { if (allowAttachments) event.preventDefault() }} onDrop={event => { if (allowAttachments && event.dataTransfer.files.length) { event.preventDefault(); attach(event.dataTransfer.files) } }}>
    {attachments.length ? <div className="flex gap-2 overflow-x-auto p-2">{attachments.map(item => <AgentAttachmentChip key={item.id} attachment={item} onRemove={() => files.remove(item.id)} onRetry={() => files.retry(item)} />)}</div> : null}
    <Textarea ref={textInput} value={text} onChange={event => setText(event.target.value)} aria-label={m.studio_style_chat_placeholder()} placeholder={m.studio_style_chat_placeholder()} className="min-h-20 max-h-[min(24dvh,160px)] resize-none overflow-y-auto overscroll-contain border-0 shadow-none focus-visible:ring-0"
      onPaste={event => { if (allowAttachments && event.clipboardData.files.length) { event.preventDefault(); attach(event.clipboardData.files) } }}
      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit() } }} />
    <div className="flex flex-none items-center gap-2 px-2 pb-2">{allowAttachments ? <><input className="hidden" ref={fileInput} type="file" multiple onChange={event => { if (event.target.files) attach(event.target.files); event.target.value = '' }} /><Button variant="ghost" size="icon-sm" disabled={disabled || pending} aria-label={m.workflow_canvas_agent_add_attachment()} onClick={() => fileInput.current?.click()}><Paperclip aria-hidden /></Button></> : null}
      <Button variant="ghost" size="icon-sm" disabled={disabled || pending} aria-label={m.canvas_assets_global()} onClick={() => setLibraryOpen(true)}><Library aria-hidden /></Button>
      <span className="min-w-0 flex-1">{error ? <StageActionError error={error} /> : null}</span><Button disabled={!canSend} aria-label={m.workflow_canvas_agent_send()} size="icon-sm" onClick={() => void submit()}>{pending || uploading ? <Loader2 aria-hidden className="animate-spin" /> : <ArrowUp aria-hidden />}</Button></div>
  </div>
    {libraryOpen ? <GlobalAssetPicker returnFocus={() => textInput.current?.focus({ preventScroll: true })} kinds={allowAttachments ? ['text', 'image'] : ['text']} onClose={() => setLibraryOpen(false)} onSelect={asset => {
      if (asset.textContent !== undefined) setText(current => [current.trimEnd(), asset.textContent].filter(Boolean).join('\n\n'))
      else if (allowAttachments && asset.mediaObject) files.attachMedia(asset.mediaObject, asset.displayName)
    }} /> : null}
  </>
}
