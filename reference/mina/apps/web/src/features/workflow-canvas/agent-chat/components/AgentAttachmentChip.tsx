import * as uiMessages from '@mina/i18n/messages'
import { FileText, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@mina/ui/components/button'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { DocumentTextPreview } from '../../../../components/media/DocumentTextPreview'
import { MediaImage } from '../../../../components/media/MediaImage'
import { ImageHoverPreview } from '../../../../components/media/ImageHoverPreview'
import {
  formatAttachmentBytes,
  isImageMimeType,
} from '../domain/chat-attachments'
import type { AgentChatDraftAttachment } from '../store/agent-chat-ui-store'

interface AgentAttachmentChipProps {
  attachment: AgentChatDraftAttachment
  onRemove(): void
  onRetry(): void
}

export function AgentAttachmentChip({ attachment, onRemove, onRetry }: AgentAttachmentChipProps) {
  const m = useMessages()
  const zh = useI18n().locale === 'zh-Hans'
  const [preview, setPreview] = useState(false)
  const mediaObject = attachment.mediaObject
  const isImage = isImageMimeType(mediaObject?.mimeType ?? attachment.mimeType)
  const retryLabel = mediaObject && !isImage ? (uiMessages.ui_retry_extraction({}, { locale: zh ? "zh-Hans" : "en" })) : m.workflow_canvas_agent_retry_attachment()
  return (
    <div className="group flex h-11 w-44 flex-none items-center gap-2 rounded-sm bg-muted px-2" title={attachment.error ?? attachment.fileName}>
      <div className="grid size-7 flex-none place-items-center overflow-hidden rounded-xs bg-background">
        {mediaObject && isImage ? (
          <ImageHoverPreview alt={attachment.fileName} source={{ type: 'media', media: { mediaObjectId: mediaObject.id, url: `mina://media/${mediaObject.id}` } }}>
            <button type="button" aria-label={attachment.fileName} className="size-full">
              <MediaImage alt="" className="size-full object-cover" source={{ type: 'media', media: { mediaObjectId: mediaObject.id, url: `mina://media/${mediaObject.id}` } }} />
            </button>
          </ImageHoverPreview>
        ) : attachment.extracted ? (
          <button type="button" title={uiMessages.ui_view_extracted_text({}, { locale: zh ? "zh-Hans" : "en" })} className="grid size-full place-items-center rounded-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)" aria-label={`${uiMessages.ui_view_text({}, { locale: zh ? "zh-Hans" : "en" })}: ${attachment.fileName}`} onClick={() => setPreview(true)}>
            <FileText aria-hidden="true" className="size-3.5 text-muted-foreground" />
          </button>
        ) : (
          <FileText aria-hidden="true" className="size-3.5 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{attachment.fileName}</div>
        <div className="truncate text-micro text-muted-foreground" aria-live="polite">
          {attachment.status === 'error'
            ? attachment.error ?? m.workflow_canvas_agent_upload_failed()
            : attachment.status === 'uploading'
              ? m.workflow_canvas_uploading()
              : attachment.status === 'parsing'
                ? (uiMessages.ui_extracting_text({}, { locale: zh ? "zh-Hans" : "en" }))
                : attachment.extracted ? (uiMessages.ui_characters_extracted({ value1: attachment.extracted.text.length }, { locale: zh ? "zh-Hans" : "en" })) : formatAttachmentBytes(attachment.size)}
        </div>
      </div>
      {attachment.status === 'error' && attachment.file ? (
        <Button
          aria-label={retryLabel}
          title={retryLabel}
          onClick={onRetry}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <RefreshCw aria-hidden="true" className="size-3" />
        </Button>
      ) : null}
      <Button
        aria-label={m.workflow_canvas_agent_remove_attachment()}
        onClick={onRemove}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X aria-hidden="true" className="size-3" />
      </Button>
      <DocumentTextPreview name={attachment.fileName} document={attachment.extracted} open={preview} onOpenChange={setPreview} />
    </div>
  )
}
