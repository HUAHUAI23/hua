import { editTimeline, offsetAtSource, snapToFrame, sourceAtOffset, type Edit, type EditClip, type EditConflict, type Take } from '@mina/contracts/modules/production/edit-protocol'

export const timecode = (ms: number): string => {
  const value = Math.max(0, ms)
  return `${Math.floor(value / 60_000)}:${(value % 60_000 / 1000).toFixed(2).padStart(5, '0')}`
}
export const takeResource = (mediaObjectId: string) => ({ id: mediaObjectId, mediaObjectId, url: `mina://media/${mediaObjectId}`, kind: 'video' as const, role: 'generated_video' as const, index: 0 })
export const clipFromTake = (take: Take): EditClip | null => !take.missing && take.durationMs ? {
  id: `clip_${crypto.randomUUID()}`, shotId: take.shotId, take: { mediaObjectId: take.mediaObjectId, taskId: take.taskId, nodeId: take.nodeId },
  in: 0, out: take.durationMs, audio: 'keep', note: '', lastEditedBy: 'person',
} : null

/** Milliseconds are the document's only unit; display and gestures snap to the source's frame rate. */
export function trimClip(clip: EditClip, edge: 'in' | 'out', ms: number, duration: number, fps = 30): EditClip {
  const frame = Math.max(1, Math.round(1000 / fps)), end = Math.max(1, Math.round(duration))
  const value = Math.max(0, Math.min(end, snapToFrame(ms, fps)))
  const next = edge === 'in' ? Math.max(0, Math.min(value, clip.out - Math.min(frame, clip.out)))
    : Math.min(end, Math.max(value, clip.in + Math.min(frame, end - clip.in)))
  return { ...clip, [edge]: next, lastEditedBy: 'person' }
}
export function splitPoint(edit: Edit, ms: number, takes: readonly Take[]) {
  const point = atTimeline(edit, ms)
  if (!point) return null
  const fps = takes.find(take => take.mediaObjectId === point.clip.take.mediaObjectId)?.fps ?? 30
  const frame = Math.max(1, Math.round(1000 / fps)), sourceMs = snapToFrame(point.sourceMs, fps)
  return sourceMs - point.clip.in >= frame && point.clip.out - sourceMs >= frame ? { ...point, sourceMs } : null
}
export function splitClip(edit: Edit, ms: number, takes: readonly Take[], id = `clip_${crypto.randomUUID()}`): Edit | null {
  const point = splitPoint(edit, ms, takes)
  if (!point) return null
  return { ...edit, clips: edit.clips.flatMap(clip => clip.id === point.clip.id
    // The held frame stays at the end, the dissolve and the sound's shift at the start.
    ? [{ ...withoutKeys(clip, ['holdMs']), out: point.sourceMs, lastEditedBy: 'person' as const }, { ...withoutKeys(clip, ['dissolveMs', 'audioShiftMs']), id, in: point.sourceMs, lastEditedBy: 'person' as const }]
    : [clip]) }
}

/** A selected clip can be trimmed visually at the playhead, only within its own span. */
export function trimAtPlayhead(edit: Edit, id: string, edge: 'in' | 'out', ms: number, takes: readonly Take[]): EditClip | null {
  const index = edit.clips.findIndex(clip => clip.id === id), clip = edit.clips[index]
  if (!clip) return null
  const start = editTimeline(edit)[index]!.start
  if (ms <= start || ms >= start + offsetAtSource(clip, clip.out)) return null
  const take = takes.find(take => take.mediaObjectId === clip.take.mediaObjectId)
  const next = trimClip(clip, edge, sourceAtOffset(clip, ms - start), take?.durationMs ?? clip.out, take?.fps)
  return next[edge] === clip[edge] ? null : next
}

/** A tiny external clock; playback never rerenders the workbench or material bin. */
export const createPlaybackClock = () => {
  let value = 0
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: number) => { if (next !== value) { value = next; listeners.forEach(listener => listener()) } },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
export type PlaybackClock = ReturnType<typeof createPlaybackClock>
/**
 * The clip shown at a timeline time, and the source time it shows. A dissolve is shown as a cut where
 * the next clip starts; on a held frame the source time is the clip's out.
 */
export function atTimeline(edit: Edit, ms: number) {
  const timeline = editTimeline(edit)
  for (const [index, clip] of edit.clips.entries()) {
    const start = timeline[index]!.start, next = timeline[index + 1]
    if (!next || ms < next.start) return { index, clip, sourceMs: sourceAtOffset(clip, ms - start), start }
  }
  return null
}
/** Where a clip's source time sits on the timeline. */
export const timelineAt = (edit: Edit, index: number, sourceMs: number): number => {
  const clip = edit.clips[index]
  return clip ? (editTimeline(edit)[index]?.start ?? 0) + offsetAtSource(clip, sourceMs) : 0
}
const withoutKeys = <T extends object>(value: T, keys: Array<keyof T>): T => {
  const next = { ...value }
  for (const key of keys) delete next[key]
  return next
}

export function resolveField(edit: Edit, conflict: EditConflict, incoming: boolean): Edit {
  if (!incoming) return edit
  const next = structuredClone(edit), value = conflict.incoming
  if (!conflict.clipId) {
    if (conflict.field === 'order' && Array.isArray(value)) {
      const order = new Map(value.map((id, index) => [id, index]))
      next.clips.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
    } else if (conflict.field === 'mode' && (value === 'free' || value === 'storyboard')) next.mode = value
    else if (conflict.field === 'notes') { if (typeof value === 'string') next.notes = value; else delete next.notes }
  } else if (conflict.field === 'audioRegions') {
    const regions = (next.audioRegions ?? []).filter(region => region.id !== conflict.clipId)
    next.audioRegions = value ? [...regions,value as NonNullable<Edit['audioRegions']>[number]] : regions
  } else if (conflict.field === 'clip') {
    const index = next.clips.findIndex(clip => clip.id === conflict.clipId)
    if (index >= 0) next.clips.splice(index, 1)
    if (value) next.clips.splice(index < 0 ? next.clips.length : index, 0, value as EditClip)
  } else {
    const clip = next.clips.find(item => item.id === conflict.clipId)
    if (clip) { if (value === undefined) delete (clip as unknown as Record<string, unknown>)[conflict.field]; else (clip as unknown as Record<string, unknown>)[conflict.field] = value; clip.lastEditedBy = 'person' }
  }
  return next
}
