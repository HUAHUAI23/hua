/** Renders bounded story-asset imagery with an accessible hover enlargement. */
import type { StoryAssetImage } from '@mina/contracts/modules/story-assets'
import { Maximize2 } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@mina/ui/components/hover-card'
import { cn } from '@mina/ui/lib/utils'

import { MediaImage } from '../../../components/media/MediaImage'
import { mediaObjectContentUrl } from '../../../lib/media-url'

interface StoryAssetImagePreviewProps {
  alt: string
  className?: string | undefined
  compact?: boolean | undefined
  emptyLabel: string
  hint: string
  image: StoryAssetImage | undefined
  onOpen?(): void
  positionLabel?: string | undefined
}

export function StoryAssetImagePreview({
  alt,
  className,
  compact = false,
  emptyLabel,
  hint,
  image,
  onOpen,
  positionLabel,
}: StoryAssetImagePreviewProps) {
  const containerClassName = compact ? 'size-20' : 'aspect-square w-full max-w-56'

  if (!image) {
    const empty = (
      <span className={cn(
        containerClassName,
        'grid flex-none place-items-center overflow-hidden rounded-md bg-muted px-2 text-center text-xs text-muted-foreground',
        className,
      )}>
        {emptyLabel}
      </span>
    )
    return onOpen ? (
      <button aria-label={`${alt} · ${emptyLabel}`} className="rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={onOpen} type="button">
        {empty}
      </button>
    ) : empty
  }

  const frame = (
    <span className={cn(
      containerClassName,
      'group/image relative grid flex-none place-items-center overflow-hidden rounded-md bg-muted',
      className,
    )}>
      <MediaImage
        alt={alt}
        className={cn('size-full', compact ? 'object-cover' : 'object-contain')}
        decoding="async"
        loading="lazy"
        source={{ media: { mediaObjectId: image.mediaObjectId, url: mediaObjectContentUrl(image.mediaObjectId) }, type: 'media' }}
      />
      <span className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1 rounded-md bg-background/88 px-1.5 py-1 text-[10px] font-medium text-foreground opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/image:opacity-100 group-focus-visible/image:opacity-100">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Maximize2 aria-hidden="true" className="size-3" />
          {compact ? null : hint}
        </span>
        {positionLabel ? <span className="shrink-0 tabular-nums">{positionLabel}</span> : null}
      </span>
    </span>
  )

  return (
    <HoverCard closeDelay={80} openDelay={180}>
      <HoverCardTrigger asChild>
        <button
          aria-label={`${alt} · ${hint}`}
          className="block flex-none rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onOpen}
          type="button"
        >
          {frame}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 p-2" collisionPadding={12} side="right" sideOffset={10}>
        <div className="grid h-80 place-items-center overflow-hidden rounded-md bg-muted">
          <MediaImage
            alt={alt}
            className="size-full object-contain"
            source={{ media: { mediaObjectId: image.mediaObjectId, url: mediaObjectContentUrl(image.mediaObjectId) }, type: 'media' }}
          />
        </div>
        <p className="m-0 truncate px-1 pt-2 text-xs font-medium text-foreground">{alt}</p>
      </HoverCardContent>
    </HoverCard>
  )
}
