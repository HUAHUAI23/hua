import type { ReactNode } from 'react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@mina/ui/components/hover-card'
import { MediaImage } from './MediaImage'
import type { ImageMediaSource } from './media-source'

export function ImageHoverPreview({ alt, children, source }: {
  alt: string
  children: ReactNode
  source: ImageMediaSource
}) {
  return (
    <HoverCard openDelay={180} closeDelay={80}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent side="top" align="start" collisionPadding={12} className="z-[80] w-[min(420px,calc(100vw-24px))] max-h-(--radix-hover-card-content-available-height) overflow-hidden p-2">
        <MediaImage alt={alt} source={source} className="h-[min(360px,45dvh)] w-full object-contain" />
        {alt ? <p className="m-0 truncate pt-1 text-xs text-muted-foreground">{alt}</p> : null}
      </HoverCardContent>
    </HoverCard>
  )
}
