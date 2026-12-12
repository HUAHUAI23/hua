import { useRef } from 'react'
import { cn } from '@mina/ui/lib/utils'

import { MediaVideo } from '../../../../components/media/MediaVideo'

/**
 * One span of the reference video, played on its own: it starts at the span, and at its end it
 * either stops or, when looping, starts over. The source is the whole reference, so nothing new
 * is cut or uploaded to show a span.
 */
export function ReferenceSpan({ mediaObjectId, start, end, label, autoPlay = false, loop = false, className }: {
  mediaObjectId: string
  start: number
  end: number
  label: string
  autoPlay?: boolean
  loop?: boolean
  className?: string
}) {
  const player = useRef<HTMLVideoElement | null>(null)
  return <MediaVideo ref={player} controls preload="metadata" aria-label={label} muted={autoPlay} playsInline
    className={cn('max-h-48 w-full rounded-md bg-black object-contain', className)}
    resource={{ id: mediaObjectId, kind: 'video', role: 'generated_video', index: 0, url: `mina://media/${mediaObjectId}`, mediaObjectId }}
    onLoadedMetadata={() => {
      const element = player.current
      if (!element) return
      element.currentTime = start
      if (autoPlay) void element.play().catch(() => undefined)
    }}
    onPlay={() => { const element = player.current; if (element && (element.currentTime < start || element.currentTime >= end)) element.currentTime = start }}
    onTimeUpdate={() => {
      const element = player.current
      if (!element || element.currentTime < end) return
      element.currentTime = start
      if (!loop) element.pause()
    }} />
}
