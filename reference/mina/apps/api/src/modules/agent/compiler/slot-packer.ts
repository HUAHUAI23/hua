import type { CompileReport } from '@mina/contracts/modules/agent/plan-graph'

import { addAdjustment } from './compile-report'
import type {
  AudioReference,
  PackedReferenceSlots,
  ReferenceSlotLimits,
  ResolvedPromptReference,
  VisualReference,
} from './compiler-types'

const placeholderLabel = (ref: ResolvedPromptReference): string =>
  ref.source.type === 'placeholder' ? ref.source.label : ref.label

export const packReferenceSlots = (
  refs: ResolvedPromptReference[],
  limits: ReferenceSlotLimits,
  report: CompileReport,
): PackedReferenceSlots => {
  const visuals: VisualReference[] = []
  const audios: AudioReference[] = []
  const videos: ResolvedPromptReference[] = []
  const truncatedRefs: ResolvedPromptReference[] = []

  for (const ref of refs) {
    if (ref.kind === 'audio') {
      if (audios.length < limits.maxAudios) {
        audios.push({
          ...(ref.asset ? { asset: ref.asset } : {}),
          expectedKind: 'audio',
          firstStart: ref.firstStart,
          label: ref.label,
          ...(ref.mediaObjectId ? { mediaObjectId: ref.mediaObjectId } : {}),
          refKey: ref.refKey,
          source: ref.source.type === 'media_object'
            ? { type: 'media_object', mediaObjectId: ref.source.mediaObjectId }
            : { type: 'placeholder', label: placeholderLabel(ref) },
        })
      } else {
        truncatedRefs.push(ref)
      }
      continue
    }
    if (ref.kind === 'video') {
      if (videos.length < limits.maxVideos) {
        videos.push(ref)
      } else {
        truncatedRefs.push(ref)
      }
      continue
    }
    if (visuals.length < limits.maxImages) {
      visuals.push({
        ...(ref.asset ? { asset: ref.asset } : {}),
        expectedKind: 'image',
        firstStart: ref.firstStart,
        label: ref.label,
        ...(ref.mediaObjectId ? { mediaObjectId: ref.mediaObjectId } : {}),
        refKey: ref.refKey,
        source: ref.source.type === 'media_object'
          ? { type: 'media_object', mediaObjectId: ref.source.mediaObjectId }
          : ref.source.type === 'generated'
            ? { type: 'generated', nodeKey: ref.source.nodeKey }
            : ref.source.type === 'shot_output'
              ? { type: 'shot_output', shotId: ref.source.shotId }
              : { type: 'placeholder', label: placeholderLabel(ref) },
      })
    } else {
      truncatedRefs.push(ref)
    }
  }

  for (const ref of truncatedRefs) {
    addAdjustment(report, 'reference_cap_truncated', { refKey: ref.refKey })
  }

  return {
    audios,
    truncatedRefs,
    videos,
    visuals,
  }
}
