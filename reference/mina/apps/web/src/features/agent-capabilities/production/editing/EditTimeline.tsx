import { memo, useLayoutEffect, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  clipSpanMs,
  editDurationMs,
  editTimeline,
  sourceAtOffset,
  type Edit,
  type EditClip,
  type Take,
} from '@mina/contracts/modules/production/edit-protocol'
import { GripVertical, Maximize2, Scissors, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@mina/ui/components/tooltip'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { useRefreshableMediaUrl } from '../../../../components/media/refreshable-media'
import { previewUrlForMedia } from '../../../../lib/media-url'
import { timecode, trimClip, type PlaybackClock } from './timeline'

export const SpriteStrip = memo(function SpriteStrip({
  take,
  from,
  to,
  count = 4,
}: {
  take?: Take | undefined
  from: number
  to: number
  count?: number
}) {
  const mediaObjectId = take?.spriteMediaObjectId
  const source = useMemo(() => ({ mediaObjectId, url: mediaObjectId ? `mina://media/${mediaObjectId}` : '' }), [mediaObjectId])
  const url = useRefreshableMediaUrl({
    key: `edit-sprite:${mediaObjectId ?? ''}`,
    resolveUrl: (nonce) => previewUrlForMedia(source, nonce),
  })
  const sprite = take?.sprite
  if (!sprite || !url.src) return <span aria-hidden="true" className="block h-9 bg-muted" />
  const scale = 36 / sprite.height,
    frames = Math.max(1, Math.min(12, count))
  return (
    <span aria-hidden="true" className="flex h-9 overflow-hidden">
      {Array.from({ length: frames }, (_, index) => {
        const time = from + ((to - from) * index) / frames,
          frame = Math.min(sprite.frames - 1, Math.floor(time / sprite.intervalMs))
        return (
          <span
            key={index}
            className="h-9 min-w-0 flex-1 bg-muted"
            style={{
              backgroundImage: `url("${url.src}")`,
              backgroundSize: `${sprite.width * sprite.columns * scale}px auto`,
              backgroundPosition: `${-(frame % sprite.columns) * sprite.width * scale}px ${-Math.floor(frame / sprite.columns) * sprite.height * scale}px`,
            }}
          />
        )
      })}
    </span>
  )
})

function ClipTrimHandles({
  clip,
  take,
  pixelsPerSecond,
  snapSource,
  onChange,
  onBegin,
  onEnd,
  onCancel,
  onPreview,
}: {
  clip: EditClip
  take?: Take | undefined
  pixelsPerSecond: number
  snapSource(): number
  onChange(clip: EditClip): void
  onBegin(): void
  onEnd(): void
  onCancel(): void
  onPreview(clip: EditClip, ms: number): void
}) {
  const m = useMessages(),
    cleanup = useRef<(() => void) | null>(null)
  const gestureScale = useRef(pixelsPerSecond)
  useEffect(() => () => cleanup.current?.(), [])
  const start = (event: PointerEvent<HTMLButtonElement>, edge: 'in' | 'out') => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    cleanup.current?.()
    gestureScale.current = pixelsPerSecond
    onBegin()
    const element = event.currentTarget,
      pointerId = event.pointerId,
      startX = event.clientX,
      initial = clip[edge],
      snap = snapSource()
    element.setPointerCapture(pointerId)
    let latestX = startX,
      frame = 0,
      ended = false
    const apply = () => {
      // The timeline shows the source at the clip's speed.
      const value = initial + (((latestX - startX) * 1000) / gestureScale.current) * (clip.speed ?? 1)
      const next = trimClip(
        clip,
        edge,
        ((Math.abs(value - snap) / (clip.speed ?? 1)) * gestureScale.current) / 1000 <= 6 ? snap : value,
        take?.durationMs ?? clip.out,
        take?.fps,
      )
      onChange(next)
      onPreview(next, next[edge])
    }
    const move = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      latestX = pointer.clientX
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          apply()
        })
    }
    const detach = () => {
      cancelAnimationFrame(frame)
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', end)
      element.removeEventListener('pointercancel', cancel)
      element.removeEventListener('lostpointercapture', cancel)
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
      cleanup.current = null
    }
    const end = (pointer: globalThis.PointerEvent) => {
      if (ended || pointer.pointerId !== pointerId) return
      ended = true
      latestX = pointer.clientX
      apply()
      detach()
      onEnd()
    }
    const cancel = () => {
      if (!ended) {
        ended = true
        detach()
        onCancel()
      }
    }
    cleanup.current = cancel
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', end)
    element.addEventListener('pointercancel', cancel)
    element.addEventListener('lostpointercapture', cancel)
  }
  return (
    <TooltipProvider>
      {(['in', 'out'] as const).map((edge) => (
        <Tooltip key={edge}>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={edge === 'in' ? m.agent_edit_drag_start() : m.agent_edit_drag_end()}
              className={cn(
                'absolute inset-y-0 z-10 h-auto w-4 cursor-ew-resize touch-none rounded-xs bg-primary p-0 text-primary-foreground opacity-0 hover:bg-primary/90 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100',
                edge === 'in' ? 'left-0' : 'right-0',
              )}
              onPointerDown={(event) => start(event, edge)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && cleanup.current) {
                  event.preventDefault()
                  event.stopPropagation()
                  cleanup.current()
                  return
                }
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                event.stopPropagation()
                const next = trimClip(
                  clip,
                  edge,
                  clip[edge] + ((event.key === 'ArrowRight' ? 1 : -1) * 1000) / (take?.fps ?? 30),
                  take?.durationMs ?? clip.out,
                  take?.fps,
                )
                onBegin()
                onChange(next)
                onEnd()
                onPreview(next, next[edge])
              }}
            >
              <span className="h-7 w-1 rounded-full bg-primary-foreground/80" />
            </Button>
          </TooltipTrigger>
          <TooltipContent sideOffset={8}>{edge === 'in' ? m.agent_edit_drag_start() : m.agent_edit_drag_end()}</TooltipContent>
        </Tooltip>
      ))}
    </TooltipProvider>
  )
}

function TimelineClip({
  clip,
  take,
  index,
  width,
  overlap,
  pixelsPerSecond,
  snapSource,
  selected,
  editable,
  visible,
  onSelect,
  onTrim,
  onBegin,
  onEnd,
  onCancel,
  onPreview,
  onSeek,
}: {
  clip: EditClip
  take?: Take | undefined
  index: number
  width: number
  overlap: number
  pixelsPerSecond: number
  snapSource(): number
  selected: boolean
  editable: boolean
  visible: boolean
  onSelect(additive: boolean): void
  onTrim(clip: EditClip): void
  onBegin(): void
  onEnd(): void
  onCancel(): void
  onPreview(clip: EditClip, ms: number): void
  onSeek(offset: number): void
}) {
  const m = useMessages(),
    sortable = useSortable({ id: clip.id, data: { kind: 'clip' }, disabled: !editable })
  return (
    <div
      ref={sortable.setNodeRef}
      style={{
        width,
        marginLeft: overlap ? -overlap : undefined,
        transform: CSS.Transform.toString(sortable.transform),
        transition: sortable.transition,
      }}
      className={cn(
        'group relative flex-none overflow-hidden rounded-md border bg-background text-xs',
        selected ? 'z-10 border-primary ring-1 ring-inset ring-primary' : 'border-border',
        sortable.isDragging && 'z-20 opacity-60',
        clip.lastEditedBy === 'agent' && 'bg-accent/50',
      )}
      data-testid="timeline-clip"
      data-clip-id={clip.id}
      data-selected={selected}
      data-dragging={sortable.isDragging}
    >
      <Button
        {...sortable.attributes}
        {...sortable.listeners}
        variant="ghost"
        size="sm"
        className={cn(
          'flex h-8 w-full min-w-0 justify-start gap-1 overflow-hidden rounded-none px-5 text-xs',
          editable && 'cursor-grab touch-none active:cursor-grabbing',
        )}
        aria-label={m.agent_edit_reorder({ index: index + 1 })}
        aria-pressed={selected}
        onClick={(event) => onSelect(event.shiftKey || event.metaKey || event.ctrlKey)}
      >
        {editable ? <GripVertical className="size-3 shrink-0 text-muted-foreground" /> : null}
        <span className="truncate">
          {m.agent_edit_clip({ index: index + 1 })}
          {take && width >= 140 ? ` · v${take.index}` : ''}
        </span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="block h-9 w-full overflow-hidden rounded-none p-0"
        aria-label={m.agent_edit_seek_clip({ index: index + 1 })}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          onSelect(event.shiftKey || event.metaKey || event.ctrlKey)
          onSeek(Math.max(0, Math.min(clipSpanMs(clip), ((event.clientX - rect.left) * 1000) / pixelsPerSecond)))
        }}
      >
        {visible ? (
          <SpriteStrip take={take} from={clip.in} to={clip.out} count={Math.ceil(width / 64)} />
        ) : (
          <span className="block h-9 bg-muted" />
        )}
      </Button>
      <div className="flex h-6 items-center justify-between overflow-hidden whitespace-nowrap px-5 text-micro text-muted-foreground tabular-nums">
        <span>
          {timecode(clipSpanMs(clip))}
          {clipMarks(clip)}
        </span>
        {width >= 120 ? <span>{clip.audio === 'mute' ? m.agent_edit_muted() : m.agent_edit_sound()}</span> : null}
      </div>
      {editable ? (
        <ClipTrimHandles
          clip={clip}
          take={take}
          pixelsPerSecond={pixelsPerSecond}
          snapSource={snapSource}
          onChange={onTrim}
          onBegin={onBegin}
          onEnd={onEnd}
          onCancel={onCancel}
          onPreview={onPreview}
        />
      ) : null}
    </div>
  )
}

/** The editing beyond the trim a clip carries, in a few characters. */
const clipMarks = (clip: EditClip): string =>
  [
    clip.speed && clip.speed !== 1 ? ` · ${clip.speed}×` : '',
    clip.reframe && clip.reframe.zoom > 1 ? ` · ${clip.reframe.zoom}×⌗` : '',
    clip.holdMs ? ` · +${(clip.holdMs / 1000).toFixed(1)}s` : '',
    clip.dissolveMs ? ` · ◇${(clip.dissolveMs / 1000).toFixed(1)}s` : '',
    clip.audioShiftMs ? ` · ♪${clip.audioShiftMs > 0 ? '+' : ''}${(clip.audioShiftMs / 1000).toFixed(1)}s` : '',
  ].join('')

function TimelinePlayhead({ clock, pixelsPerSecond, total }: { clock: PlaybackClock; pixelsPerSecond: number; total: number }) {
  const marker = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const update = () => {
      if (marker.current)
        marker.current.style.transform = `translateX(${(Math.min(total, Math.max(0, clock.get())) / 1000) * pixelsPerSecond}px)`
    }
    update()
    return clock.subscribe(update)
  }, [clock, pixelsPerSecond, total])
  return (
    <div
      ref={marker}
      className="pointer-events-none absolute inset-y-0 left-0 z-20 w-px bg-primary"
      aria-hidden="true"
      data-testid="timeline-playhead"
    >
      <span className="absolute top-0 left-1/2 size-2 -translate-x-1/2 rounded-b-sm bg-primary" />
    </div>
  )
}

export function EditTimeline({
  snap = true,
  audio,
  edit,
  takes,
  selected,
  editable = true,
  clock,
  onSelect,
  onTrim,
  onBegin,
  onEnd,
  onCancel,
  onPreview,
  onSeek,
}: {
  snap?: boolean
  audio?: import('react').ReactNode
  edit: Edit
  takes: readonly Take[]
  selected: ReadonlySet<string>
  editable?: boolean
  clock: PlaybackClock
  onSelect(id: string, additive: boolean): void
  onTrim(clip: EditClip): void
  onBegin(): void
  onEnd(): void
  onCancel(): void
  onPreview(clip: EditClip, ms: number): void
  onSeek(ms: number): void
}) {
  const m = useMessages(),
    viewport = useRef<HTMLDivElement>(null),
    rulerCleanup = useRef<(() => void) | null>(null)
  const [width, setWidth] = useState(640),
    [zoom, setZoom] = useState(1),
    [scrollLeft, setScrollLeft] = useState(0)
  const [follow, setFollow] = useState(true)
  const anchor = useRef<{ ms: number; x: number } | null>(null)
  const byMedia = useMemo(() => new Map(takes.map((take) => [take.mediaObjectId, take])), [takes])
  const total = editDurationMs(edit)
  // Zoom is a viewing decision. Ripple trims must not rescale every other clip mid-gesture.
  const [fitDuration, setFitDuration] = useState(() => Math.max(1000, total))
  const wasEmpty = useRef(!edit.clips.length)
  useEffect(() => {
    if (wasEmpty.current && edit.clips.length) setFitDuration(Math.max(1000, total))
    wasEmpty.current = !edit.clips.length
  }, [edit.clips.length, total])
  const pixelsPerSecond = Math.max(0.001, ((width - 16) * 1000) / fitDuration) * zoom
  const trackWidth = Math.max(width - 16, (total / 1000) * pixelsPerSecond)
  const scale = pixelsPerSecond / 1000
  useLayoutEffect(() => {
    const el = viewport.current
    if (el && anchor.current) {
      el.scrollLeft = anchor.current.ms * scale - anchor.current.x
      anchor.current = null
    }
  }, [scale])
  function resizeZoom(next: number, offset?: number) {
    const el = viewport.current
    if (!el || zoom === next) return
    const cursor = clock.get() * scale - el.scrollLeft
    const x = offset ?? (cursor >= 0 && cursor < el.clientWidth ? cursor : el.clientWidth / 2)
    anchor.current = { ms: (el.scrollLeft + x) / scale, x }
    setZoom(next)
  }
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      resizeZoom(Math.min(64, Math.max(1, zoom * (e.deltaY > 0 ? 0.5 : 2))), e.clientX - el.getBoundingClientRect().left - 8)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [scale, zoom, clock])
  useEffect(() => {
    if (!follow) return
    return clock.subscribe(() => {
      const el = viewport.current
      if (!el || el.scrollWidth <= el.clientWidth) return
      const x = clock.get() * scale
      if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 16) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25)
    })
  }, [clock, scale, follow])
  const intervals = [100, 200, 500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 300_000, 600_000]
  const interval =
    intervals.find((ms) => (ms / 1000) * pixelsPerSecond >= 72) ?? Math.ceil(72_000 / pixelsPerSecond / 600_000) * 600_000
  const firstTick = Math.max(0, Math.floor(((scrollLeft / pixelsPerSecond) * 1000) / interval))
  const ticks = Array.from(
    { length: Math.ceil(width / ((interval / 1000) * pixelsPerSecond)) + 2 },
    (_, i) => (firstTick + i) * interval,
  ).filter((ms) => ms <= total)
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    setWidth(element.clientWidth)
    observer.observe(element)
    return () => {
      observer.disconnect()
      rulerCleanup.current?.()
    }
  }, [])
  const seekRuler = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    const element = event.currentTarget,
      pointerId = event.pointerId
    element.focus({ preventScroll: true })
    rulerCleanup.current?.()
    element.setPointerCapture(pointerId)
    const seek = (clientX: number) =>
      onSeek(Math.max(0, Math.min(total, ((clientX - element.getBoundingClientRect().left) * 1000) / pixelsPerSecond)))
    seek(event.clientX)
    const move = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId === pointerId) seek(pointer.clientX)
    }
    const end = () => {
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', end)
      element.removeEventListener('pointercancel', end)
      element.removeEventListener('lostpointercapture', end)
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
      rulerCleanup.current = null
    }
    rulerCleanup.current = end
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', end)
    element.addEventListener('pointercancel', end)
    element.addEventListener('lostpointercapture', end)
  }
  const placed = editTimeline(edit)
  return (
    <div className="grid min-w-0 gap-2" aria-label={m.agent_edit_timeline()} data-edit-timeline>
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">
          <span title={m.agent_studio_shortcuts()}>{m.agent_studio_drop()}</span>
        </span>
        <details className="max-w-72">
          <summary>⌨</summary>
          {m.agent_studio_shortcuts()}
        </details>
        <Button size="xs" variant={follow ? 'secondary' : 'ghost'} aria-pressed={follow} onClick={() => setFollow(!follow)}>
          {m.agent_studio_follow()}
        </Button>
        <span className="tabular-nums">{zoom}×</span>
        <HoverTooltip label={m.agent_edit_zoom_out()}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.agent_edit_zoom_out()}
            disabled={zoom <= 1}
            onClick={() => resizeZoom(Math.max(1, zoom / 2))}
          >
            <ZoomOut />
          </Button>
        </HoverTooltip>
        <HoverTooltip label={m.agent_edit_zoom_in()}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.agent_edit_zoom_in()}
            disabled={zoom >= 64}
            onClick={() => resizeZoom(Math.min(64, zoom * 2))}
          >
            <ZoomIn />
          </Button>
        </HoverTooltip>
        <HoverTooltip label={m.agent_edit_zoom_fit()}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.agent_edit_zoom_fit()}
            onClick={() => {
              anchor.current = null
              setZoom(1)
              setFitDuration(Math.max(1000, total))
              viewport.current?.scrollTo({ left: 0 })
            }}
          >
            <Maximize2 />
          </Button>
        </HoverTooltip>
      </div>
      <div
        data-track-scroll
        ref={viewport}
        className="min-w-0 overflow-x-auto rounded-md bg-muted/50 p-2"
        onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)}
      >
        {!edit.clips.length && audio}
        {!edit.clips.length ? (
          <div className="flex min-h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Scissors className="size-4" />
            {m.agent_edit_empty()}
          </div>
        ) : (
          <div data-time-scale={scale} className="relative" style={{ width: trackWidth }}>
            <Button
              variant="ghost"
              size="sm"
              aria-label={m.agent_edit_ruler()}
              className="relative mb-2 block h-7 w-full touch-none overflow-hidden rounded-none border-x-0 border-t-0 border-b border-border p-0"
              onPointerDown={seekRuler}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                event.stopPropagation()
                onSeek(Math.max(0, Math.min(total, clock.get() + ((event.key === 'ArrowRight' ? 1 : -1) * 1000) / 30)))
              }}
            >
              {ticks.map((ms) => (
                <span
                  key={ms}
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 border-l border-border pl-1 text-micro font-normal text-muted-foreground tabular-nums"
                  style={{ left: (ms / 1000) * pixelsPerSecond }}
                >
                  {timecode(ms)}
                </span>
              ))}
            </Button>
            <TimelinePlayhead clock={clock} pixelsPerSecond={pixelsPerSecond} total={total} />
            <SortableContext items={edit.clips.map((clip) => clip.id)} strategy={horizontalListSortingStrategy}>
              <div className="flex min-h-24 items-start">
                {edit.clips.map((clip, index) => {
                  // A dissolve overlaps the clip before it.
                  const start = placed[index]!.start,
                    clipWidth = (placed[index]!.span / 1000) * pixelsPerSecond
                  return (
                    <TimelineClip
                      key={clip.id}
                      clip={clip}
                      take={byMedia.get(clip.take.mediaObjectId)}
                      index={index}
                      width={clipWidth}
                      overlap={(placed[index]!.dissolveMs / 1000) * pixelsPerSecond}
                      pixelsPerSecond={pixelsPerSecond}
                      selected={selected.has(clip.id)}
                      editable={editable}
                      visible={
                        (start / 1000) * pixelsPerSecond + clipWidth >= scrollLeft - width &&
                        (start / 1000) * pixelsPerSecond <= scrollLeft + 2 * width
                      }
                      onSelect={(additive) => onSelect(clip.id, additive)}
                      onTrim={onTrim}
                      snapSource={() => (snap ? sourceAtOffset(clip, clock.get() - start) : Number.NaN)}
                      onBegin={() => {
                        onSelect(clip.id, false)
                        onBegin()
                      }}
                      onEnd={onEnd}
                      onCancel={onCancel}
                      onPreview={onPreview}
                      onSeek={(ms) => onSeek(start + ms)}
                    />
                  )
                })}
              </div>
            </SortableContext>
            <div style={{ width: (total / 1000) * pixelsPerSecond }}>{audio}</div>
          </div>
        )}
      </div>
    </div>
  )
}
