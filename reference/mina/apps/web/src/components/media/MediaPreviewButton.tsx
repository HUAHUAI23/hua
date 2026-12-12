import { useRef, useState } from 'react'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { FileText, Film, Image, Maximize2, Music } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@mina/ui/components/tooltip'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'
import { FullscreenMediaViewer } from './FullscreenMediaViewer'
import { MediaImage } from './MediaImage'
import { MediaVideo } from './MediaVideo'

const icons = { image: Image, video: Film, audio: Music, file: FileText }

export function MediaPreviewButton({ id, kind, url, title, disabled = false, thumbnail = false, className }: {
  id: string
  kind: 'image' | 'video' | 'audio' | 'file'
  url: string
  title: string
  disabled?: boolean
  thumbnail?: boolean
  className?: string
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const Icon = icons[kind]
  const resource: NodeOutputResource | undefined = kind === 'file' ? undefined : {
    id, kind, index: 0, role: kind === 'video' ? 'reference_video' : kind === 'audio' ? 'reference_audio' : 'reference_image', url,
  }
  const fallback = <Icon aria-hidden="true" className="size-4 text-foreground-quaternary" />
  const label = m.assets_preview_label({ title })

  return <>
    <TooltipProvider><Tooltip><TooltipTrigger asChild>
      <Button ref={trigger} aria-label={label} className={cn(thumbnail ? 'size-10 shrink-0 overflow-hidden bg-muted p-0' : 'size-7', className)}
        disabled={disabled || !resource} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); setOpen(true) }} size="icon" type="button" variant="ghost">
        {thumbnail && resource && !disabled ? kind === 'image'
          ? <MediaImage alt="" className="size-full object-cover" loading="lazy" source={{ type: 'media', media: resource }} fallback={fallback} />
          : kind === 'video'
            ? <MediaVideo className="size-full object-cover" resource={resource} muted playsInline preload="metadata" fallback={fallback} />
            : fallback
          : thumbnail ? fallback : <Maximize2 aria-hidden="true" className="size-4" />}
      </Button>
    </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip></TooltipProvider>
    {resource ? <FullscreenMediaViewer item={open ? { resource, title } : undefined} messages={m}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}
      onOpenChange={setOpen} /> : null}
  </>
}
