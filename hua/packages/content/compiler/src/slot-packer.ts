/** Assign media and upstream outputs to separate, ordered prompt slots. */
import type { CompileReport, PlanBinding } from '@hua/contracts'
import { resolveVideoMode, type ShotCapabilities, type ShotSettings } from './capability.ts'
import type { PromptBinding, ResolvedPrompt, ShotReferences } from './references.ts'

type Kind = PromptBinding['kind']
type Target = NonNullable<CompileReport['mode']> | 'keyframe'

/** One numbered input, with every stable key that must render to the same token. */
export interface PackedSlot {
  readonly key: string
  readonly kind: Kind
  readonly slot: PlanBinding['slot']
  readonly order: number
  readonly source: PromptBinding['source']
  readonly refKeys: readonly string[]
}

/** Stored media become plan bindings. Generated frames stay in mediaSlots for edge construction. */
export interface PackedPrompt {
  readonly mediaSlots: readonly PackedSlot[]
  readonly bindings: readonly PlanBinding[]
}

/** A blocked shot still exposes the inputs that fit for preview. */
export interface PackedShot {
  readonly video: PackedPrompt
  readonly keyframe?: PackedPrompt
  readonly report: CompileReport
}

function limits(target: Target, model: ShotCapabilities): Record<Kind, number> {
  if (target !== 'keyframe' && !model.durations[target]?.length) return { image: 0, audio: 0, video: 0 }
  switch (target) {
    case 'keyframe': return { image: model.maxKeyframeInputs, audio: 0, video: 0 }
    case 'text_to_video': return { image: 0, audio: 0, video: 0 }
    case 'first_frame': return { image: 1, audio: 0, video: 0 }
    case 'first_last_frame': return { image: 2, audio: 0, video: 0 }
    case 'reference_images': return { image: model.maxReferenceImages, audio: model.maxReferenceAudio, video: model.maxReferenceVideos }
  }
}

function slotName(target: Target, kind: Kind, index: number): PlanBinding['slot'] {
  if (kind === 'video') return 'referenceVideos'
  if (kind === 'audio') return 'referenceAudios'
  if (target === 'keyframe') return 'inputImages'
  if (target === 'first_frame' || target === 'first_last_frame') return index === 0 ? 'firstFrame' : 'lastFrame'
  return 'referenceImages'
}

function pack(prompt: ResolvedPrompt, target: Target, model: ShotCapabilities, report: CompileReport): PackedPrompt {
  const capacity = limits(target, model)
  const slots: Record<Kind, PackedSlot[]> = { image: [], video: [], audio: [] }
  const aliases = new Map<string, [string, ...string[]]>()
  for (const { refKey, kind, source } of prompt.bindings) {
    const media = source.type === 'media_object' ? `${kind}:${source.mediaId}` : undefined
    const existing = media && aliases.get(media)
    if (existing) {
      report.adjustments.push({ code: 'duplicate_reference_merged', before: refKey, after: existing[0] })
      existing.push(refKey)
      continue
    }
    const index = slots[kind].length
    if (index >= capacity[kind]) {
      const reason = `reference_${kind}_${capacity[kind] ? 'cap_exceeded' : 'unsupported'}`
      // Frame markers are not manifest keys and cannot appear in CompileReport.blockedRefs.
      if (media && !report.blockedRefs.some(ref => ref.refKey === refKey && ref.expectedKind === kind)) {
        report.blockedRefs.push({ refKey, expectedKind: kind, reason })
      }
      report.issues.push({ code: reason, severity: 'error', message: refKey })
      continue
    }
    const refKeys: [string, ...string[]] = [refKey]
    if (media) aliases.set(media, refKeys)
    const slot = slotName(target, kind, index)
    slots[kind].push({
      key: `slot-${kind}-${index + 1}`, kind, slot, source, refKeys, order: slot === 'lastFrame' ? 0 : index,
    })
  }
  const mediaSlots = [...slots.image, ...slots.video, ...slots.audio]
  if ((target === 'reference_images' && !prompt.bindings.length)
    || (target === 'first_frame' && !slots.image.length)
    || (target === 'first_last_frame' && slots.image.length < 2)) {
    report.issues.push({ code: 'missing_mode_input', severity: 'error' })
  }
  const bindings = mediaSlots.flatMap(({ source, slot, order, refKeys }) => source.type === 'media_object'
    ? [{ refKeys: [...refKeys], mediaObjectId: source.mediaId, slot, order, required: true }] : [])
  return { mediaSlots, bindings }
}

/**
 * @param references Resolved prompts in first-use order and their diagnostics.
 * @param model Effective slot limits and supported durations for the selected models.
 * @param settings Draft mode, duration and optional storyboard override.
 * @returns Independent still and video slots plus a shared report, without rendering tokens.
 */
export function packShotSlots(references: ShotReferences, model: ShotCapabilities, settings: ShotSettings): PackedShot {
  const report: CompileReport = {
    adjustments: [],
    blockedRefs: [...references.blockedRefs],
    issues: references.issues.map(({ code, severity, refKey }) => ({ code, severity, message: refKey })),
  }
  const mode = resolveVideoMode(references.video, model, settings, report)
  const video = pack(references.video, mode, model, report)
  if (model.referenceAudioRequiresVisualInput
    && video.mediaSlots.some(({ kind }) => kind === 'audio')
    && !video.mediaSlots.some(({ kind }) => kind === 'image' || kind === 'video')) {
    report.issues.push({ code: 'reference_audio_requires_visual_input', severity: 'error' })
  }
  const keyframe = references.keyframe && pack(references.keyframe, 'keyframe', model, report)
  return { video, ...(keyframe && { keyframe }), report }
}
