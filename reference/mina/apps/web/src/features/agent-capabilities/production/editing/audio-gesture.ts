import { editTimeline, type Edit } from '@mina/contracts/modules/production/edit-protocol'
import type { AudioRegion } from '@mina/contracts/modules/media/composition'

export function dragRegion(region: AudioRegion, action: 'move' | 'in' | 'out', delta: number, duration: number): AudioRegion {
  const ms = Math.round(delta)
  if (action === 'move') return { ...region, startMs: Math.max(0, region.startMs + ms) }
  const shift = Math.min(region.sourceOutMs - region.sourceInMs - 1, Math.max(-Math.min(region.startMs, region.sourceInMs), ms))
  const next =
    action === 'in'
      ? { ...region, sourceInMs: region.sourceInMs + shift, startMs: region.startMs + shift }
      : { ...region, sourceOutMs: Math.max(region.sourceInMs + 1, Math.min(duration, region.sourceOutMs + ms)) }
  const length = next.sourceOutMs - next.sourceInMs
  next.fadeInMs = Math.min(length, next.fadeInMs)
  next.fadeOutMs = Math.min(length - next.fadeInMs, next.fadeOutMs)
  return next
}

/** Linked regions follow their clip's project position. Deleting the picture unlinks the sound. */
export function followPicture(before: Edit, after: Edit): Edit {
  if (!after.audioRegions?.some((r) => r.linkedClipId) || before.clips === after.clips) return after
  const starts = (edit: Edit) => {
    const timeline = editTimeline(edit)
    return new Map(edit.clips.map((clip, i) => [clip.id, timeline[i]!.start]))
  }
  const old = starts(before),
    next = starts(after)
  return {
    ...after,
    audioRegions: after.audioRegions.map((region) => {
      const { linkedClipId, ...sound } = region
      if (!linkedClipId) return region
      const start = next.get(linkedClipId)
      if (start === undefined) return sound
      return { ...region, startMs: Math.max(0, region.startMs + start - (old.get(linkedClipId) ?? start)) }
    }),
  }
}
