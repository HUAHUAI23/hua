import { AudioPreview } from './RoomControls'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Edit, EditClip, Take } from '@mina/contracts/modules/production/edit-protocol'
import { editDurationMs, editTimeline, offsetAtSource } from '@mina/contracts/modules/production/edit-protocol'
import { AlertCircle, ChevronLeft, ChevronRight, Pause, Play, SkipBack } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Slider } from '@mina/ui/components/slider'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { useMessages } from '../../../../app/i18n-provider'
import { atTimeline, takeResource, timecode, timelineAt } from './timeline'

/** The picture cropped around (x, y), as the export crops it: a scale about the point that keeps the window inside the frame. */
const reframeStyle = (clip: EditClip | undefined) => {
  const reframe = clip?.reframe
  if (!reframe || reframe.zoom <= 1) return undefined
  const z = reframe.zoom, half = 1 / (2 * z), origin = (center: number) => (Math.min(1 - half, Math.max(half, center)) - half) / (1 - 1 / z) * 100
  return { transform: `scale(${z})`, transformOrigin: `${origin(reframe.x)}% ${origin(reframe.y)}%` }
}
/** The picture's own area inside the player, as object-contain places it. */
const pictureBox = (size: { width: number; height: number } | null | undefined) => size
  ? { width: `min(100cqw, calc(100cqh * ${size.width / size.height}))`, height: `min(100cqh, calc(100cqw * ${size.height / size.width}))` }
  : undefined
const rateOf = (clip: EditClip | undefined, speed: number) => speed * (clip?.speed ?? 1)

export interface VirtualPlayerHandle {
  toggle(): void
  play(speed?: number): void
  pause(): void
  shuttle(direction: -1): void
  seek(ms: number): void
  position(): number
  speed(value: number): void
}

/**
 * Exactly two decoders: the active clip and the next clip. No rendered preview or full timeline download.
 * Speed, the held last frame and the reframe are previewed; a dissolve is previewed as a cut where the
 * next clip starts, and a shifted sound cut with the picture.
 */
export const VirtualPlayer = forwardRef<VirtualPlayerHandle, { edit: Edit; takes: readonly Take[]; onClip?(id: string): void; onTime?(ms: number): void }>(function VirtualPlayer({ edit, takes, onClip, onTime }, ref) {
  const m = useMessages()
  const videos = useRef<Array<HTMLVideoElement | null>>([null, null]), active = useRef(0), playing = useRef(false)
  const position = useRef(0), plan = useRef({ index: 0, sourceMs: edit.clips[0]?.in ?? 0 }), lastPaint = useRef(0), reverseTimer = useRef(0)
  // While a clip's last frame is held: when the hold began and the timeline time it began at.
  const holding = useRef<{ at: number; from: number } | null>(null)
  const previousEdit = useRef(edit), [failed, setFailed] = useState(false), [retryKey, setRetryKey] = useState(0)
  const latest = useRef(edit); latest.current = edit
  const [slots, setSlots] = useState<[number, number]>([0, 1]), [slot, setSlot] = useState(0), [isPlaying, setIsPlaying] = useState(false), [time, setTime] = useState(0)
  const slotsRef = useRef<[number, number]>([0, 1])
  // Each decoder's picture size: the reframe crops inside the picture, not the letterboxed player.
  const [sizes, setSizes] = useState<Array<{ width: number; height: number } | null>>([null, null])
  const updateSlots = (next: [number, number]) => { slotsRef.current = next; setSlots(next) }
  const total = editDurationMs(edit), speed = useRef(1)
  const byId = useMemo(() => new Map(takes.map(take => [take.mediaObjectId, take])), [takes])
  const resources = useMemo(() => slots.map(index => {
    const clip = edit.clips[index]
    return clip ? takeResource(byId.get(clip.take.mediaObjectId)?.proxyMediaObjectId ?? clip.take.mediaObjectId) : null
  }), [slots, edit.clips, byId])

  const seek = (ms: number) => {
    ms = Math.max(0, Math.min(editDurationMs(latest.current), ms))
    const found = atTimeline(latest.current, ms)
    if (!found) { position.current = 0; setTime(0); onTime?.(0); return }
    const current = plan.current.index === found.index ? active.current : 1 - active.current
    videos.current.forEach(video => video?.pause()); holding.current = null
    active.current = current; setSlot(current)
    plan.current = { index: found.index, sourceMs: found.sourceMs }; position.current = ms; setTime(ms); onTime?.(ms); setFailed(false)
    const next: [number, number] = [0, 0]; next[current] = found.index; next[1 - current] = found.index + 1
    const buffered = slotsRef.current[current] === found.index
    updateSlots(next)
    const element = videos.current[current]
    // loadedmetadata prepares a changed source; an already buffered source can seek immediately.
    if (buffered && element?.readyState) { element.currentTime = found.sourceMs / 1000; element.playbackRate = rateOf(found.clip, speed.current); if (playing.current) void element.play().catch(() => { playing.current = false; setIsPlaying(false) }) }
    onClip?.(found.clip.id)
  }
  const pause = () => {
    window.clearInterval(reverseTimer.current); reverseTimer.current = 0
    playing.current = false; setIsPlaying(false); videos.current.forEach(video => video?.pause()); holding.current = null
  }
  const play = (rate = 1) => {
    if (!latest.current.clips.length) return
    window.clearInterval(reverseTimer.current); reverseTimer.current = 0
    speed.current = rate; playing.current = true; setIsPlaying(true)
    if (position.current >= editDurationMs(latest.current) - 1) seek(0)
    const video = videos.current[active.current]
    if (video) { video.playbackRate = rateOf(latest.current.clips[plan.current.index], rate); void video.play().catch(() => { playing.current = false; setIsPlaying(false) }) }
  }
  const toggle = () => { if (playing.current || reverseTimer.current) pause(); else play() }
  const step = (direction: -1 | 1) => {
    pause()
    const clip = atTimeline(latest.current, position.current)?.clip
    const fps = takes.find(take => take.mediaObjectId === clip?.take.mediaObjectId)?.fps ?? 30
    seek(position.current + direction * 1000 / fps)
  }
  useImperativeHandle(ref, () => ({ toggle, seek, pause, play, shuttle: () => {
    pause()
    // Browsers do not support negative playback rates. Seek the loaded proxy
    // backwards without another decoder or a server-side preview render.
    reverseTimer.current = window.setInterval(() => { seek(position.current - 80); if (position.current <= 0) pause() }, 80)
  }, position: () => position.current, speed: value => { speed.current = value; const video = videos.current[active.current]; if (video) video.playbackRate = rateOf(latest.current.clips[plan.current.index], value) } }))

  useEffect(() => {
    const old = atTimeline(previousEdit.current, position.current)
    previousEdit.current = edit
    const index = edit.clips.findIndex(clip => clip.id === old?.clip.id), clip = edit.clips[index]
    seek(clip && old ? timelineAt(edit, index, old.sourceMs) : position.current)
  }, [edit])

  useEffect(() => {
    let cancelled = false, frame = 0, timer = 0
    const element = videos.current[slot]
    const tick = () => {
      if (cancelled) return
      if (active.current !== slot || videos.current[slot] !== element) return
      const document = latest.current, clip = document.clips[plan.current.index], video = videos.current[active.current]
      if (clip && video && playing.current) {
        const sourceMs = video.currentTime * 1000, timeline = editTimeline(document), place = timeline[plan.current.index]!
        // The clip gives way where the next one starts (a dissolve is previewed as a cut there).
        const rangeEnd = place.start + offsetAtSource(clip, clip.out), stop = timeline[plan.current.index + 1]?.start ?? place.end
        const atRangeEnd = !holding.current && (sourceMs >= clip.out - 12 || video.ended)
        if (atRangeEnd && stop - rangeEnd > 12) { video.pause(); holding.current = { at: performance.now(), from: Math.max(rangeEnd, position.current) } }
        const at = holding.current ? holding.current.from + (performance.now() - holding.current.at) * speed.current : place.start + offsetAtSource(clip, sourceMs)
        position.current = Math.min(at, stop)
        if (performance.now() - lastPaint.current > 100) { setTime(position.current); onTime?.(position.current); lastPaint.current = performance.now() }
        if (at >= stop - 12 || (atRangeEnd && !holding.current)) {
          video.pause(); holding.current = null
          const nextIndex = plan.current.index + 1, nextClip = document.clips[nextIndex]
          if (!nextClip) { playing.current = false; setIsPlaying(false); setTime(editDurationMs(document)); position.current = editDurationMs(document); onTime?.(position.current) }
          else {
            const nextSlot = 1 - active.current, nextVideo = videos.current[nextSlot]
            plan.current = { index: nextIndex, sourceMs: nextClip.in }; active.current = nextSlot; setSlot(nextSlot)
            if (nextVideo?.readyState) { nextVideo.currentTime = nextClip.in / 1000; nextVideo.muted = nextClip.audio === 'mute'; nextVideo.playbackRate = rateOf(nextClip, speed.current); void nextVideo.play().catch(() => { playing.current = false; setIsPlaying(false) }) }
            const nextSlots: [number, number] = [...slotsRef.current]
            nextSlots[1 - nextSlot] = nextIndex + 1
            updateSlots(nextSlots)
            onClip?.(nextClip.id)
          }
        }
      }
      if (playing.current && active.current === slot && videos.current[slot] === element) {
        if (element?.requestVideoFrameCallback && !element.paused) frame = element.requestVideoFrameCallback(tick)
        else timer = window.setTimeout(tick, 25)
      }
    }
    // A video-frame callback is not guaranteed after the final decoded frame.
    // Natural media end must advance the timeline too, including a full-length take.
    element?.addEventListener('ended', tick)
    tick()
    return () => { cancelled = true; element?.removeEventListener('ended', tick); if (frame) element?.cancelVideoFrameCallback(frame); window.clearTimeout(timer) }
  }, [slot, resources[slot], isPlaying])
  useEffect(() => () => { window.clearInterval(reverseTimer.current); playing.current = false; videos.current.forEach(video => video?.pause()) }, [])

  const prepare = (which: number, element: HTMLVideoElement) => {
    if (videos.current[which] !== element) return
    const targetIndex = slotsRef.current[which]
    const clip = latest.current.clips[targetIndex!]
    if (!clip) return
    element.currentTime = (which === active.current ? Math.max(clip.in, Math.min(clip.out, plan.current.sourceMs)) : clip.in) / 1000
    element.muted = which !== active.current || clip.audio === 'mute'; element.playbackRate = rateOf(clip, speed.current)
    if (which === active.current && playing.current) void element.play().catch(() => { playing.current = false; setIsPlaying(false) })
  }
  return <div className="grid gap-2" data-testid="virtual-player">
    {edit.audioRegions?.filter(r => !r.mute && time >= r.startMs-500 && time < r.startMs+r.sourceOutMs-r.sourceInMs).map(region => <AudioPreview key={region.id} region={region} time={time} playing={isPlaying} rate={speed.current} />)}
    <div className="relative aspect-video max-h-[42dvh] w-full overflow-hidden rounded-md bg-media-viewer [container-type:size]">
      {resources.map((resource, which) => resource ? <div key={`${which}:${slots[which]}:${resource.mediaObjectId}:${retryKey}`} style={pictureBox(sizes[which])}
        className={`absolute inset-0 m-auto overflow-hidden ${sizes[which] ? '' : 'size-full'} ${which === slot ? '' : 'invisible'}`}><MediaVideo resource={resource} ref={element => { videos.current[which] = element }} playsInline preload={which === slot ? 'metadata' : 'auto'}
        className="size-full object-contain" style={reframeStyle(edit.clips[slots[which]!])} onLoadedMetadata={event => {
          const element = event.currentTarget
          if (element.videoWidth && element.videoHeight) setSizes(previous => previous.map((size, index) => index === which ? { width: element.videoWidth, height: element.videoHeight } : size))
          prepare(which, element)
        }}
        onError={event => {
          // A source can emit an error after its slot has been replaced. Only
          // surface an error for the element and clip that are still active;
          // stale decoder events must not stop a healthy preview.
          if (videos.current[which] !== event.currentTarget || slotsRef.current[which] !== plan.current.index || which !== active.current) return
          pause(); setFailed(true)
        }}
        onCanPlay={event => { if (videos.current[which] === event.currentTarget && slotsRef.current[which] === plan.current.index && which === active.current && playing.current && event.currentTarget.paused) { event.currentTarget.muted = latest.current.clips[plan.current.index]?.audio === 'mute'; void event.currentTarget.play().catch(() => {}) } }} /></div> : null)}
      {failed ? <div role="alert" className="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-muted text-xs text-muted-foreground"><AlertCircle className="size-5" /><span>{m.agent_edit_preview_failed()}</span><Button size="xs" variant="outline" onClick={() => { setFailed(false); setRetryKey(value => value + 1) }}>{m.agent_edit_retry()}</Button></div> : null}
    </div>
    <div className="flex h-8 items-center gap-2">
      <Button size="icon-sm" variant="ghost" aria-label={m.agent_edit_restart()} onClick={() => seek(0)}><SkipBack /></Button>
      <Button size="icon-sm" variant="ghost" aria-label={isPlaying ? m.agent_edit_pause() : m.agent_edit_play()} onClick={toggle} disabled={!edit.clips.length}>{isPlaying ? <Pause /> : <Play />}</Button>
      <Button size="icon-sm" variant="ghost" aria-label={m.agent_edit_previous_frame()} onClick={() => step(-1)} disabled={!edit.clips.length}><ChevronLeft /></Button>
      <Button size="icon-sm" variant="ghost" aria-label={m.agent_edit_next_frame()} onClick={() => step(1)} disabled={!edit.clips.length}><ChevronRight /></Button>
      <Slider aria-label={m.agent_edit_playhead()} className="min-w-12 flex-1" min={0} max={Math.max(total, 1)} step={1} value={[Math.min(time, total)]} onValueChange={values => seek(values[0] ?? 0)} />
      <span className="w-28 text-right text-xs text-muted-foreground tabular-nums">{timecode(time)} / {timecode(total)}</span>
    </div>
  </div>
})
