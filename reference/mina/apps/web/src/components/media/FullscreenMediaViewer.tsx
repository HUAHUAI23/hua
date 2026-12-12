import { Pause, Play, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Slider } from '@mina/ui/components/slider'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../lib/i18n-messages'
import { previewUrlForMedia } from '../../lib/media-url'
import { ZoomableMediaImage } from './ZoomableMediaImage'
import { MediaVideo } from './MediaVideo'
import { useRefreshableMediaUrl } from './refreshable-media'

export interface FullscreenMediaViewerItem {
  poster?: NodeOutputResource | undefined
  resource: NodeOutputResource
  title?: string | undefined
}

interface FullscreenMediaViewerProps {
  onCloseAutoFocus?: ((event: Event) => void) | undefined
  item: FullscreenMediaViewerItem | undefined
  messages: WebMessages
  onOpenChange(open: boolean): void
}

export const fullscreenMediaViewerClassNames = {
  dialog: cn(
    'inset-0 left-0 top-0 h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0',
    'dark grid gap-0 overflow-hidden rounded-none border-0 bg-media-viewer p-0 text-foreground shadow-none ring-0',
    'sm:max-w-none',
  ),
  fallback: 'grid min-h-40 place-items-center self-center justify-self-center px-4 text-center text-sm text-muted-foreground',
  header: 'flex h-12 min-w-0 flex-none items-center justify-between gap-2 border-b border-border bg-media-viewer px-3 sm:gap-3 sm:px-4',
  media: 'block h-full max-h-full min-h-0 w-full min-w-0 max-w-full object-contain',
  mediaFrame: 'relative grid h-full min-h-0 w-full min-w-0 place-items-center overflow-hidden',
  shell: 'grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] bg-media-viewer',
  title: 'truncate text-sm font-semibold text-foreground',
  toolbar: 'flex flex-none items-center gap-1',
  videoControlButton: 'flex-none',
  videoControls: 'absolute inset-x-3 bottom-3 z-10 grid gap-2 rounded-md border border-border bg-popover p-3 text-foreground shadow-floating sm:inset-x-4 sm:bottom-4',
  videoProgress: 'w-full cursor-pointer [&_[data-slot=slider-range]]:bg-foreground [&_[data-slot=slider-thumb]]:border-foreground',
  videoTime: 'min-w-[4.75rem] text-right text-xs tabular-nums text-muted-foreground',
  videoToolbar: 'flex min-w-0 items-center gap-3',
  viewport: 'grid min-h-0 min-w-0 overflow-hidden bg-media-viewer',
}

const isFiniteDuration = (value: number): boolean => Number.isFinite(value) && value > 0

export const formatFullscreenMediaTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '0:00'
  }
  const rounded = Math.floor(seconds)
  const minutes = Math.floor(rounded / 60)
  const remainingSeconds = rounded % 60
  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`
}

function FullscreenVideo({
  item,
  messages: m,
  title,
}: {
  item: FullscreenMediaViewerItem
  messages: WebMessages
  title: string
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [paused, setPaused] = useState(true)
  const canSeek = isFiniteDuration(duration)

  const syncFromVideo = useCallback((video: HTMLVideoElement) => {
    setCurrentTime(Number.isFinite(video.currentTime) ? video.currentTime : 0)
    setDuration(isFiniteDuration(video.duration) ? video.duration : 0)
    setPaused(video.paused)
  }, [])

  useEffect(() => {
    setCurrentTime(0)
    setDuration(0)
    setPaused(true)
  }, [item.resource.id, item.resource.url])

  const togglePlayback = () => {
    const video = videoRef.current
    if (!video) {
      return
    }
    if (video.paused) {
      void video.play().catch(() => undefined)
      return
    }
    video.pause()
  }

  const seekTo = (nextTime: number) => {
    const video = videoRef.current
    if (!video || !canSeek || !Number.isFinite(nextTime)) {
      return
    }
    const clamped = Math.min(Math.max(nextTime, 0), duration)
    video.currentTime = clamped
    setCurrentTime(clamped)
  }

  return (
    <>
      <MediaVideo
        autoPlay
        className={fullscreenMediaViewerClassNames.media}
        fallback={<div className={fullscreenMediaViewerClassNames.fallback}>{m.workflow_canvas_preview_unavailable()}</div>}
        onClick={togglePlayback}
        onDurationChange={(event) => syncFromVideo(event.currentTarget)}
        onEnded={(event) => syncFromVideo(event.currentTarget)}
        onLoadedMetadata={(event) => syncFromVideo(event.currentTarget)}
        onPause={(event) => syncFromVideo(event.currentTarget)}
        onPlay={(event) => syncFromVideo(event.currentTarget)}
        onTimeUpdate={(event) => syncFromVideo(event.currentTarget)}
        playsInline
        posterResource={item.poster}
        preload="metadata"
        ref={videoRef}
        resource={item.resource}
      />
      <div className={fullscreenMediaViewerClassNames.videoControls}>
        <Slider
          aria-label={title}
          className={fullscreenMediaViewerClassNames.videoProgress}
          disabled={!canSeek}
          max={canSeek ? duration : 0}
          min={0}
          onValueChange={([value]) => seekTo(value ?? 0)}
          step={0.01}
          value={[canSeek ? Math.min(currentTime, duration) : 0]}
        />
        <div className={fullscreenMediaViewerClassNames.videoToolbar}>
          <Button
            aria-label={paused ? m.workflow_canvas_play_video() : title}
            className={fullscreenMediaViewerClassNames.videoControlButton}
            onClick={togglePlayback}
            size="icon"
            type="button"
            variant="ghost"
          >
            {paused ? <Play aria-hidden="true" className="size-4" /> : <Pause aria-hidden="true" className="size-4" />}
          </Button>
          <span className={fullscreenMediaViewerClassNames.videoTime}>
            {formatFullscreenMediaTime(currentTime)}
            {' / '}
            {canSeek ? formatFullscreenMediaTime(duration) : '--:--'}
          </span>
        </div>
      </div>
    </>
  )
}

function FullscreenAudio({ item, title, unavailable }: { item: FullscreenMediaViewerItem; title: string; unavailable: string }) {
  const media = useRefreshableMediaUrl({
    key: `audio:${item.resource.mediaObjectId ?? ''}:${item.resource.url}`,
    resolveUrl: useCallback(nonce => previewUrlForMedia(item.resource, nonce), [item.resource]),
  })
  return !media.src || media.failed
    ? <div className={fullscreenMediaViewerClassNames.fallback}>{unavailable}</div>
    : <audio aria-label={title} className="w-full max-w-lg" controls autoPlay preload="metadata" src={media.src} onError={() => media.refresh()} />
}

export function FullscreenMediaViewer({ item, messages: m, onOpenChange, onCloseAutoFocus }: FullscreenMediaViewerProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const open = Boolean(item)
  const title = item?.title
    ?? (item?.resource.kind === 'video' ? m.workflow_canvas_video() : m.workflow_canvas_image())

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent ref={dialogRef} tabIndex={-1} onOpenAutoFocus={event => { event.preventDefault(); dialogRef.current?.focus() }} aria-describedby={undefined} className={fullscreenMediaViewerClassNames.dialog} showCloseButton={false} onCloseAutoFocus={onCloseAutoFocus}
        onKeyDownCapture={event => {
          // The zoom field uses Escape to cancel an edit. Otherwise close the
          // viewer even when Radix's tooltip dismiss layer consumed Escape first.
          if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) {
            event.preventDefault(); event.stopPropagation(); onOpenChange(false)
          }
        }}
        onEscapeKeyDown={event => {
          event.preventDefault(); event.stopPropagation()
          if (!(event.target instanceof HTMLInputElement)) onOpenChange(false)
        }}
        onPointerDown={event => event.stopPropagation()}>
        <div className={fullscreenMediaViewerClassNames.shell}>
          <header className={fullscreenMediaViewerClassNames.header}>
            <DialogHeader className="min-w-0 gap-0">
              <DialogTitle className={fullscreenMediaViewerClassNames.title}>{title}</DialogTitle>
            </DialogHeader>
            <div className={fullscreenMediaViewerClassNames.toolbar}>
              <span aria-hidden="true" className="px-1 text-xs text-muted-foreground">Esc</span>
              <HoverTooltip label={m.workflow_canvas_close_media_viewer()} side="bottom">
                <DialogClose asChild>
                  <Button aria-label={m.workflow_canvas_close_media_viewer()} size="icon" type="button" variant="ghost"><X aria-hidden="true" /></Button>
                </DialogClose>
              </HoverTooltip>
            </div>
          </header>
          <div className={fullscreenMediaViewerClassNames.viewport}>
            <div className={fullscreenMediaViewerClassNames.mediaFrame}>
              {!item ? null : item.resource.kind === 'audio' ? (
                <FullscreenAudio item={item} title={title} unavailable={m.workflow_canvas_preview_unavailable()} />
              ) : item.resource.kind === 'video' ? (
                <FullscreenVideo
                  item={item}
                  messages={m}
                  title={title}
                />
              ) : (
                <ZoomableMediaImage
                  alt={title}
                  messages={m}
                  source={{ type: 'media', media: item.resource }}
                />
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
