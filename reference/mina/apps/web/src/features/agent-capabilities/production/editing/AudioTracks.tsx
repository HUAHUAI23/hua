import { useRef, useState, useSyncExternalStore } from 'react'
import { editDurationMs, editTimeline, type Edit } from '@mina/contracts/modules/production/edit-protocol'
import type { AudioRegion } from '@mina/contracts/modules/media/composition'
import { useMessages } from '../../../../app/i18n-provider'
import { dragRegion } from './audio-gesture'
import { timecode, type PlaybackClock } from './timeline'

type Gesture = { x: number; scale: number; region: AudioRegion; action: 'move' | 'in' | 'out'; base: Edit }
export function AudioTracks({
  edit,
  change,
  clock,
  durations,
  waveform,
  snap,
}: {
  edit: Edit
  change: (next: Edit) => void
  clock: PlaybackClock
  snap?: boolean
  waveform?: (region: AudioRegion) => import('react').ReactNode
  durations: Record<string, number>
}) {
  const m = useMessages()
  const cursor = useSyncExternalStore(clock.subscribe, clock.get)
  const gesture = useRef<Gesture | undefined>(undefined)
  const [preview, setPreview] = useState<AudioRegion>()
  const regions = edit.audioRegions ?? []
  if (!regions.length) return null
  const total = editDurationMs(edit) || Math.max(1, ...regions.map((r) => r.startMs + r.sourceOutMs - r.sourceInMs))
  const percent = (ms: number) => String((100 * ms) / total) + '%'
  return (
    <div className="min-w-0" title={m.agent_room_move()}>
      <div className="relative">
        <div className="flex justify-between text-xs tabular-nums">
          <span>0:00</span>
          <span>
            {m.agent_room_playhead()} {timecode(cursor)}
          </span>
          <span>{timecode(total)}</span>
        </div>
        {[...new Set(regions.map((r) => r.trackId))].map((track) => (
          <div key={track} className="my-1 grid gap-1 rounded bg-muted">
            {regions
              .filter((r) => r.trackId === track)
              .map((region) => {
                const r = preview?.id === region.id ? preview : region
                return (
                  <div key={region.id} className="relative h-9">
                    <div
                      className="absolute flex h-full min-w-5 touch-none select-none items-center rounded bg-primary text-xs text-primary-foreground"
                      style={{
                        left: percent(r.startMs),
                        width: percent(r.sourceOutMs - r.sourceInMs),
                        opacity: r.mute ? 0.5 : 1,
                      }}
                      onPointerDown={(e) => {
                        const action = (e.target as HTMLElement).dataset.edge
                        if (e.button !== 0 || !e.isPrimary) return
                        e.currentTarget.setPointerCapture(e.pointerId)
                        gesture.current = {
                          region,
                          action: action === 'in' || action === 'out' ? action : 'move',
                          x: e.clientX,
                          scale: total / e.currentTarget.parentElement!.clientWidth,
                          base: edit,
                        }
                      }}
                      onPointerMove={(e) => {
                        const g = gesture.current
                        if (!g || region.id !== g.region.id) return
                        let delta = (e.clientX - g.x) * g.scale
                        if (snap && !e.altKey) {
                          const length = g.region.sourceOutMs - g.region.sourceInMs
                          const starts =
                            g.action === 'move'
                              ? [g.region.startMs, g.region.startMs + length]
                              : [g.region.startMs + (g.action === 'out' ? length : 0)]
                          const anchors = [
                            cursor,
                            total,
                            ...editTimeline(edit).map((c) => c.start),
                            ...regions
                              .filter((r) => r.id !== region.id)
                              .flatMap((r) => [r.startMs, r.startMs + r.sourceOutMs - r.sourceInMs]),
                          ]
                          let best = g.scale * 6
                          const raw = delta
                          for (const start of starts)
                            for (const anchor of anchors) {
                              const gap = Math.abs(anchor - start - raw)
                              if (gap < best) {
                                best = gap
                                delta = anchor - start
                              }
                            }
                        }
                        setPreview(dragRegion(g.region, g.action, delta, durations[region.mediaObjectId] || region.sourceOutMs))
                      }}
                      onLostPointerCapture={() => {
                        gesture.current = undefined
                        setPreview(undefined)
                      }}
                      onPointerUp={() => {
                        if (preview && gesture.current?.base === edit && preview.id === region.id)
                          change({ ...edit, audioRegions: regions.map((item) => (item.id === region.id ? preview : item)) })
                        gesture.current = undefined
                        setPreview(undefined)
                      }}
                    >
                      <div className="pointer-events-none absolute inset-0 overflow-hidden opacity-50">{waveform?.(r)}</div>
                      <span data-edge="in" className="h-full w-2 shrink-0 cursor-ew-resize rounded-l bg-foreground/30" />
                      <span className="flex-1 cursor-grab truncate px-1">
                        {track} · {timecode(r.startMs)} · {r.gainDb} dB
                      </span>
                      <span data-edge="out" className="h-full w-2 shrink-0 cursor-ew-resize rounded-r bg-foreground/30" />
                    </div>
                  </div>
                )
              })}
          </div>
        ))}
        <div
          className="pointer-events-none absolute inset-y-0 w-px bg-destructive"
          style={{ left: percent(Math.min(cursor, total)) }}
        />
      </div>
    </div>
  )
}
