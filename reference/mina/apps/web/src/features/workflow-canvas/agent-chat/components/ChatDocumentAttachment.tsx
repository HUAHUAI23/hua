import * as uiMessages from '@mina/i18n/messages'
import type { ChatMessagePart } from '@mina/contracts/modules/chat'
import { useCallback, useState } from 'react'
import { Download, FileText } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../../app/i18n-provider'
import { DocumentTextPreview } from '../../../../components/media/DocumentTextPreview'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { getChatAttachmentText } from '../api/chat-client'

export function ChatDocumentAttachment({ part, user, threadId, messageId, partIndex }: { part: Extract<ChatMessagePart, { type: 'file' }>; user: boolean; threadId: string; messageId: string; partIndex: number }) {
  const [open, setOpen] = useState(false)
  const loadDocument = useCallback((signal: AbortSignal) => getChatAttachmentText(threadId, messageId, partIndex, signal), [threadId, messageId, partIndex])
  const zh = useI18n().locale === 'zh-Hans'
  return <div className={cn('flex min-w-0 w-full items-center gap-1', user ? 'max-w-[88%] justify-self-end' : 'max-w-full')}>
    <Button variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => setOpen(true)}><FileText /><span className="truncate">{part.name}</span></Button>
    <a href={mediaObjectContentUrl(part.mediaObjectId)} target="_blank" rel="noreferrer" aria-label={uiMessages.ui_download_original({}, { locale: zh ? "zh-Hans" : "en" })} title={uiMessages.ui_download_original({}, { locale: zh ? "zh-Hans" : "en" })} className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)"><Download className="size-4" /></a>
    <DocumentTextPreview key={part.extractedRef?.id} name={part.name} document={part.extractedRef ? undefined : part.extracted} loadDocument={loadDocument} open={open} onOpenChange={setOpen} />
  </div>
}
