import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@mina/ui/components/dialog'
import { useMessages } from '../../app/i18n-provider'
import { MediaImage } from './MediaImage'
import type { ImageMediaSource } from './media-source'

export function ImageClickPreview({ alt, children, source }: {
  alt: string
  children: ReactNode
  source: ImageMediaSource
}) {
  const m = useMessages()
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent aria-describedby={undefined} showCloseButton={false} className="h-[90dvh] w-[calc(100vw-2rem)] max-w-none grid-rows-[auto_minmax(0,1fr)] sm:max-w-none">
        <header className="flex min-w-0 items-center justify-between gap-3">
          <DialogTitle className="min-w-0 truncate">{alt || m.workflow_canvas_image()}</DialogTitle>
          <DialogClose aria-label={m.workflow_canvas_close_media_viewer()} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </header>
        <MediaImage alt={alt} source={source} className="size-full min-h-0 object-contain" fallback={<p className="self-center text-center text-muted-foreground">{m.workflow_canvas_preview_unavailable()}</p>} />
      </DialogContent>
    </Dialog>
  )
}
