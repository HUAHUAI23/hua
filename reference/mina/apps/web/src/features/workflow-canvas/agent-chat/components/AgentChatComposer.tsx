import type { ClipboardEvent, DragEvent, KeyboardEvent } from 'react'
import { useRef, useState } from 'react'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import { DOCUMENT_ACCEPT, isTextDocument } from '@mina/contracts/modules/media/document-text'
import { Button } from '@mina/ui/components/button'
import { Popover, PopoverAnchor, PopoverContent } from '@mina/ui/components/popover'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { Loader2, Paperclip, Send, X } from 'lucide-react'

import { useMessages } from '../../../../app/i18n-provider'
import { useCanvasCanEdit } from '../../store/canvas-permissions-store'
import { AgentAttachmentChip } from './AgentAttachmentChip'
import { AgentChainPicker, AgentSelectedChainChip, AgentStageChainLabel } from './AgentChainPicker'
import { AgentStageScopeLabel } from './AgentStageScopeLabel'
import { ThreadModelSwitcher } from './ThreadModelSwitcher'
import { useAgentChatComposer, type AgentChatSubmission } from './use-agent-chat-composer'
import type { AgentChatSurface } from '../domain/chat-surface'

interface AgentChatComposerProps {
  embedded?: boolean
  fixedChainKey?: ChainKey | undefined
  /**
   * 'stage' is the series workbench: the chain is decided by the stage,
   * so the picker is replaced by a read-only label. 'canvas' keeps the
   * free-form surface where choosing a chain is the point.
   */
  surface?: 'canvas' | 'stage' | AgentChatSurface
  threadId: string | undefined
  onSubmitted?: (message: AgentChatSubmission) => void
}

const acceptedUploadTypes = `image/*,video/*,audio/*,${DOCUMENT_ACCEPT},text/*,application/json,application/zip`

export function AgentChatComposer({
  embedded = false,
  fixedChainKey,
  onSubmitted,
  surface = 'canvas',
  threadId,
}: AgentChatComposerProps) {
  const surfaceDescriptor: AgentChatSurface = typeof surface === 'string'
    ? surface === 'stage'
      ? { attachments: 'any', kind: 'stage', showChainPicker: false, showThreadHistory: false }
      : { attachments: 'any', kind: 'canvas', showChainPicker: true, showThreadHistory: true }
    : surface
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const composer = useAgentChatComposer(threadId, fixedChainKey, surfaceDescriptor.attachments, onSubmitted, surfaceDescriptor.canvasNodeIds)
  const attachmentAccept = surfaceDescriptor.attachments === 'images' ? 'image/*' : surfaceDescriptor.attachments === 'documents' ? `image/*,${DOCUMENT_ACCEPT}` : acceptedUploadTypes
  const allowedFiles = (files: FileList): File[] => surfaceDescriptor.attachments === 'images'
    ? Array.from(files).filter((file) => file.type.startsWith('image/'))
    : surfaceDescriptor.attachments === 'none' ? [] : surfaceDescriptor.attachments === 'documents'
      ? Array.from(files).filter(file => file.type.startsWith('image/') || isTextDocument(file.name, file.type)) : Array.from(files)

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A stage runs one chain by definition, so '/' stays an ordinary
    // character there instead of offering a choice that does not exist.
    if (
      surfaceDescriptor.showChainPicker &&
      event.key === '/' &&
      !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      setCommandOpen(true)
      return
    }
    if (event.key === 'Escape' && commandOpen) {
      event.preventDefault()
      setCommandOpen(false)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      composer.submit()
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData.files
    const allowed = allowedFiles(files)
    if (allowed.length > 0) {
      composer.attachFiles(allowed)
    }
  }

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    const files = allowedFiles(event.dataTransfer.files)
    if (files.length === 0) {
      return
    }
    event.preventDefault()
    composer.attachFiles(files)
  }

  if (!canEdit) {
    return (
      <section
        className={cn(
          'relative grid text-foreground',
          embedded ? 'h-full min-h-0 w-full gap-0' : 'w-(--mina-wc-agent-composer-width) gap-1',
        )}
      >
        <p className="m-0 rounded-md bg-surface-container-low px-4 py-3 text-center text-xs text-foreground-secondary ring-1 ring-border">
          {m.collaboration_view_only_chat()}
        </p>
      </section>
    )
  }

  return (
    <section
      className={cn(
        'relative flex min-w-0 flex-col text-foreground',
        embedded ? 'min-h-0 w-full gap-0' : 'w-(--mina-wc-agent-composer-width) gap-1',
      )}
      onDragOver={(event) => event.preventDefault()}
      onDrop={handleDrop}
    >
      {embedded ? null : (
        <Button
          aria-label={m.workflow_canvas_agent_close()}
          className="absolute right-2 top-2 z-10 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={composer.closeComposer}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" className="size-3.5" />
        </Button>
      )}
      {surfaceDescriptor.attachments !== 'none' && composer.draftAttachments.length > 0 ? (
        <div className="flex min-w-0 flex-none gap-1.5 overflow-x-auto pr-8">
          {composer.draftAttachments.map((attachment) => (
            <AgentAttachmentChip
              attachment={attachment}
              key={attachment.id}
              onRemove={() => composer.removeDraftAttachment(attachment.id)}
              onRetry={() => composer.retryAttachment(attachment)}
            />
          ))}
        </div>
      ) : null}
      <Popover onOpenChange={setCommandOpen} open={commandOpen}>
        <PopoverAnchor asChild>
          <div
            className={cn(
              'grid overflow-hidden rounded-md border border-input bg-background transition-colors focus-within:ring-2 focus-within:ring-(--ring-soft)',
              embedded
                ? 'max-h-56 min-h-0 grid-rows-[minmax(0,1fr)_auto]'
                : 'min-h-20 shadow-floating',
            )}
          >
            <Textarea
              aria-label={m.workflow_canvas_agent_input_label()}
              className={cn(
                'resize-none rounded-none border-0 bg-transparent px-3 py-2.5 text-caption leading-6 text-foreground shadow-none placeholder:text-muted-foreground hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0',
                embedded ? 'max-h-40 min-h-14 overflow-y-auto' : 'max-h-32 min-h-11 overflow-y-auto',
              )}
              data-stage-composer={surfaceDescriptor.kind === 'stage' ? 'true' : undefined}
              onChange={(event) => composer.setDraftText(event.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={fixedChainKey === 'writing.episode_plan' ? m.studio_split_rules_placeholder() : surfaceDescriptor.kind !== 'canvas'
                ? m.series_studio_stage_input_placeholder()
                : m.workflow_canvas_agent_input_placeholder()}
              value={composer.draftText}
            />
            <footer className="flex min-h-9 min-w-0 items-center justify-between gap-2 border-t border-border/70 px-2">
              <div className="flex min-w-0 items-center gap-1">
                <input
                  accept={attachmentAccept}
                  className="hidden"
                  multiple
                  onChange={(event) => {
                    if (event.target.files) {
                      composer.attachFiles(allowedFiles(event.target.files))
                    }
                    event.target.value = ''
                  }}
                  ref={fileInputRef}
                  type="file"
                />
                {surfaceDescriptor.attachments !== 'none' ? <Button
                  aria-label={m.workflow_canvas_agent_add_attachment()}
                  className="size-7 text-muted-foreground"
                  onClick={() => fileInputRef.current?.click()}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <Paperclip aria-hidden="true" />
                </Button> : null}
                {!surfaceDescriptor.showChainPicker
                  ? (
                    <>
                      <AgentStageChainLabel chainKey={surfaceDescriptor.chainKey ?? fixedChainKey} />
                      <AgentStageScopeLabel />
                    </>
                  )
                  : <AgentSelectedChainChip onOpen={() => setCommandOpen(true)} />}
                {/* The conversation's model, switched in place from the next reply on. */}
                <ThreadModelSwitcher threadId={threadId} />
              </div>
              <div className="flex min-w-0 items-center gap-1.5">
                {composer.hasUploading ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Loader2 aria-hidden className="size-3 animate-spin" />
                    {m.workflow_canvas_uploading()}
                  </span>
                ) : null}
                <Button
                  aria-label={m.workflow_canvas_agent_send()}
                  className="size-7 [&_svg]:stroke-[2]"
                  disabled={!composer.canSend || composer.sendPending}
                  onClick={composer.submit}
                  size="icon-sm"
                  type="button"
                >
                  {composer.sendPending
                    ? <Loader2 aria-hidden="true" className="animate-spin" />
                    : <Send aria-hidden="true" />}
                </Button>
              </div>
            </footer>
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
          side="top"
          sideOffset={10}
        >
          <AgentChainPicker onSelect={() => setCommandOpen(false)} />
        </PopoverContent>
      </Popover>
      {composer.visibleError ? (
        <div className="max-h-16 overflow-y-auto rounded-md bg-destructive/8 px-2.5 py-2 text-xs text-destructive" role="alert">
          {composer.visibleError}
        </div>
      ) : null}
    </section>
  )
}
