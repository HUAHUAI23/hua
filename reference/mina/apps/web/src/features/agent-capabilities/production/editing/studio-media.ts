import { editDurationMs, editTimeline, type Edit, type EditingRoom } from '@mina/contracts/modules/production/edit-protocol'
import { MAX_COMPOSITION_CLIPS } from '@mina/contracts/modules/media/composition'

export type Material = EditingRoom['media'][number]
export type BinItem = { item: Material; version: number; duration: number; shotId?: string | undefined }
export function groupMedia(
  media: Material[],
  durations: Record<string, number>,
  shots: Map<string, { title: string; id: string }>,
  accept: (item: Material, title: string, version: number) => boolean,
  newest: boolean,
) {
  const groups = new Map<string, { key: string; title: string; items: BinItem[]; total: number }>()
  for (const item of media) {
    const key = item.node ?? '',
      shot = shots.get(key)
    const group = groups.get(key) ?? { key, title: shot?.title || key, items: [], total: 0 }
    groups.set(key, group)
    const version = item.version ?? group.total + 1
    group.total = Math.max(group.total, version)
    if (!accept(item, group.title, version)) continue
    const seconds = item.duration || durations[item.media] || 0
    group.items.push({
      item,
      version,
      shotId: shot?.id,
      duration: Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0,
    })
  }
  const visible = [...groups.values()].filter((g) => g.items.length)
  if (newest) for (const g of visible) g.items.reverse()
  return visible
}
export function cutPosition(edit: Edit, ms: number) {
  const boundaries = [...editTimeline(edit).map((c) => c.start), editDurationMs(edit)]
  const index = boundaries.reduce((best, at, i) => (Math.abs(at - ms) < Math.abs(boundaries[best]! - ms) ? i : best), 0)
  return { index, at: boundaries[index]! }
}
export function addMaterial(edit: Edit, source: BinItem, mode: 'video' | 'audio', ms: number, replaceId?: string): Edit {
  const { item, duration, shotId } = source
  if (item.missing || !duration || !['video', 'audio'].includes(item.kind ?? '')) return edit
  const mediaObjectId = item.media
  if (mode === 'audio') {
    const regions = edit.audioRegions ?? []
    if (regions.length >= 512) return edit
    const taken = new Set(regions.map((r) => r.trackId))
    let track = 1
    while (taken.has(String(track))) track++
    return {
      ...edit,
      audioRegions: [
        ...regions,
        {
          id: crypto.randomUUID(),
          mediaObjectId,
          trackId: String(track),
          startMs: Math.max(0, Math.round(ms)),
          sourceInMs: 0,
          sourceOutMs: duration,
          gainDb: 0,
          fadeInMs: 0,
          fadeOutMs: 0,
          mute: false,
        },
      ],
    }
  }
  if (item.kind !== 'video') return edit
  const take = { mediaObjectId, ...(item.task ? { taskId: item.task } : {}), ...(item.node ? { nodeId: item.node } : {}) }
  const clips = edit.clips.slice()
  if (replaceId) {
    const i = clips.findIndex((c) => c.id === replaceId),
      old = clips[i]
    if (!old) return edit
    const start = Math.max(0, Math.min(old.in, duration - (old.out - old.in)))
    const { shotId: _, ...clip } = old
    clips[i] = {
      ...clip,
      take,
      ...(shotId ? { shotId } : {}),
      in: start,
      out: Math.min(duration, start + old.out - old.in),
      lastEditedBy: 'person',
    }
  } else {
    if (clips.length >= MAX_COMPOSITION_CLIPS) return edit
    clips.splice(cutPosition(edit, ms).index, 0, {
      id: crypto.randomUUID(),
      take,
      ...(shotId ? { shotId } : {}),
      in: 0,
      out: duration,
      audio: 'keep',
      note: '',
      lastEditedBy: 'person',
    })
  }
  return { ...edit, clips }
}
export function nextCut(edit: Edit, time: number, direction: 1 | -1) {
  const cuts = editTimeline(edit).map((c) => c.start)
  return direction === 1
    ? (cuts.find((ms) => ms > time + 0.5) ?? editDurationMs(edit))
    : (cuts.reverse().find((ms) => ms < time - 0.5) ?? 0)
}
