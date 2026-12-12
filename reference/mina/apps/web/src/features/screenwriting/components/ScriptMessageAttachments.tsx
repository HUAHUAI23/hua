import type { ScriptAttachment } from '@mina/contracts/modules/screenwriting'
import { FileText } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { useCallback, useState } from 'react'
import { ImageClickPreview } from '../../../components/media/ImageClickPreview'
import { MediaImage } from '../../../components/media/MediaImage'
import { DocumentTextPreview } from '../../../components/media/DocumentTextPreview'
import { screenwritingClient } from '../api/screenwriting.client'

export function ScriptMessageAttachments({ items, scriptId, messageId, sourceItems }: { items: ScriptAttachment[]; scriptId?: string | undefined; messageId?: string | undefined; sourceItems?: ScriptAttachment[] | undefined }) {
  const [selectedIndex, setSelectedIndex] = useState<number>()
  const selected = selectedIndex === undefined ? undefined : items[selectedIndex]
  // A composer may display just one attachment from an older message. Its
  // position in that message, rather than the filtered list, authorizes the read.
  const messageIndex = selected ? (sourceItems ?? items).findIndex(item => item.mediaObjectId === selected.mediaObjectId && item.textRef?.id === selected.textRef?.id) : -1
  const loadDocument = useCallback(async (signal: AbortSignal) => {
    if (!scriptId || !messageId || messageIndex < 0) throw new Error('Attachment preview is unavailable')
    return screenwritingClient.attachments.text(scriptId, messageId, messageIndex, signal)
  }, [scriptId, messageId, messageIndex])
  return <>
    <div className="flex min-w-0 flex-wrap gap-2">
      {items.map((item, index) => item.kind === 'image' ? <ImageClickPreview key={item.mediaObjectId} alt={item.name}
        source={{ type: 'media', media: { mediaObjectId: item.mediaObjectId, url: '' } }}>
        <button type="button" aria-label={item.name} className="h-24 w-32 overflow-hidden rounded-md bg-muted hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
          <MediaImage alt={item.name} source={{ type: 'media', media: { mediaObjectId: item.mediaObjectId, url: '' } }} className="size-full object-contain" />
        </button>
      </ImageClickPreview> : <Button key={item.mediaObjectId} variant="ghost" className="min-w-0 max-w-full" onClick={() => setSelectedIndex(index)}><FileText /><span className="truncate">{item.name}</span></Button>)}
    </div>
    <DocumentTextPreview key={selected?.textRef?.id ?? selected?.mediaObjectId} name={selected?.name ?? ''}
      document={selected?.text ? { text: selected.text, ...(selected.pages ? { pages: selected.pages } : {}) } : undefined}
      loadDocument={selected ? loadDocument : undefined} open={Boolean(selected)} onOpenChange={open => { if (!open) setSelectedIndex(undefined) }} />
  </>
}
