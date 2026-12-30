import { z } from 'zod'

/**
 * What a compiled shot was compiled from, recorded on its plan item and on the canvas node it
 * became. The studio's shot table and the agent's state both judge "is this shot out of date"
 * with {@link shotCompileStaleness}, so the two can never disagree.
 *
 * Per shot, not per document: changing shot 3 makes shot 3 out of date and nothing else.
 */
export const ShotCompileInputsSchema = z.object({
  /** Digest of the shot's own text: body, duration and title. */
  shot: z.string().min(1).max(64),
  /** The asset media each reference bound when it was compiled. */
  refs: z.array(z.object({ ref: z.string().min(1).max(200), media: z.string().min(1).max(200),
    assetId: z.string().optional(), variantId: z.string().optional() })).max(64).default([]),
  /** The style revision the prompt was written under; absent when no style applied. */
  style: z.string().max(200).optional(),
  /** Digest of the video prompt as the compiler wrote it; a node whose prompt differs was edited by hand. */
  prompt: z.string().max(64).optional(),
  /**
   * What the shot took from the reference video it follows (docs/design/agent-plaza/11): the camera
   * of the reference shots it names and whether their clip could be bound. Absent when it follows none.
   */
  referenceVideo: z.string().max(64).optional(),
  /**
   * The unit whose last frame was compiled in as image 1 (docs/design/agent-plaza/36). Absent when
   * the shot was compiled as a cut: it continued none, or shot continuity was off.
   */
  continues: z.string().max(64).optional(),
})
export type ShotCompileInputs = z.infer<typeof ShotCompileInputsSchema>

export type ShotStaleReason = 'shot_changed' | 'reference_changed' | 'style_changed' | 'reference_video_changed' | 'continuity_changed' | 'continuation_unlinked'

/** Recorded as a ref's media when the shot was compiled while that ref's asset had no image. */
export const NO_IMAGE_MEDIA = 'none'

/** FNV-1a 64-bit, hex: deterministic in every runtime, which is all a change marker needs. */
const fnv1a64 = (text: string): string => {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  for (const char of text) {
    hash ^= BigInt(char.codePointAt(0) ?? 0)
    hash = (hash * prime) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, '0')
}

/** A change marker for any JSON value. */
export const compileInputDigest = (value: unknown): string => fnv1a64(JSON.stringify(value))

/** Whitespace-insensitive, so re-wrapping a line is not a change of the shot. */
export const shotTextDigest = (shot: { body: string; duration?: { kind: string; seconds?: number } | undefined; title?: string | undefined }): string =>
  fnv1a64(JSON.stringify([
    shot.body.replace(/\s+/g, ' ').trim(),
    shot.duration?.kind === 'seconds' ? shot.duration.seconds ?? null : shot.duration?.kind ?? null,
    shot.title?.trim() ?? null,
  ]))

/** Whitespace-insensitive digest of a video prompt. */
export const promptDigest = (prompt: string): string => fnv1a64(prompt.replace(/\s+/g, ' ').trim())

/** The node's prompt is no longer the one the compiler wrote: a person edited it. Unknown when nothing was recorded. */
export const shotPromptEdited = (recorded: ShotCompileInputs | undefined, prompt: string | undefined): boolean =>
  Boolean(recorded?.prompt && prompt !== undefined && promptDigest(prompt) !== recorded.prompt)

/** The style a prompt is written under, as a change marker; no style is its own value. */
export const styleDigest = (style: { image?: unknown; video?: unknown } | undefined | null): string | undefined =>
  style ? fnv1a64(JSON.stringify([style.image ?? null, style.video ?? null])) : undefined

/** The parts of an asset this check reads; both full assets and lighter projections fit. */
export interface CompileInputAsset {
  id?: string | undefined
  refKey: string
  variants: ReadonlyArray<{ id: string; refKey: string }>
  images: ReadonlyArray<{ refKey: string; mediaObjectId: string; variantId?: string | undefined; isPrimary?: boolean | undefined }>
}

/**
 * True when the media a reference bound is no longer what that reference stands for: the image is
 * gone, an `@img_` now names another file, or the state it came from has a different primary.
 * A reference to an asset this scope cannot see counts as unchanged — absence of knowledge is not
 * evidence of change.
 */
const referenceChanged = (entry: ShotCompileInputs['refs'][number], assets: readonly CompileInputAsset[],
  bindingChanged?: ReferenceBindingJudge): boolean => {
  // A missing exact ref is evidence of deletion only if its owner was loaded.
  if (entry.assetId && entry.ref.startsWith('img_')) {
    const owner = assets.find(asset => asset.id === entry.assetId)
    if (!owner) return false
    const named = owner.images.find(image => image.refKey === entry.ref)
    return !named || named.mediaObjectId !== entry.media || (!!entry.variantId && named.variantId !== entry.variantId)
  }
  const judged = bindingChanged?.(entry.ref, entry.media)
  if (judged === 'same') return false
  if (judged === 'changed') return true
  const owner = assets.find(asset => asset.refKey === entry.ref || asset.variants.some(variant => variant.refKey === entry.ref)
    || asset.images.some(image => image.refKey === entry.ref))
  if (!owner) return false
  if (entry.media === NO_IMAGE_MEDIA) {
    // Compiled from words only: any image that now stands for this ref is a change.
    const variant = owner.variants.find(candidate => candidate.refKey === entry.ref)
    return owner.images.some(image => image.refKey === entry.ref || (variant ? image.variantId === variant.id : true))
  }
  const named = owner.images.find(image => image.refKey === entry.ref)
  if (named) return named.mediaObjectId !== entry.media
  const used = owner.images.find(image => image.mediaObjectId === entry.media)
  if (!used) return true
  if (used.isPrimary) return false
  const primary = owner.images.find(image => image.variantId === used.variantId && image.isPrimary)
  return Boolean(primary && primary.mediaObjectId !== entry.media)
}

/**
 * Judges a recorded state binding by the same rule the compiler binds with
 * (`assetStateBindingChanged`); `unknown` falls back to the media comparison below.
 */
export type ReferenceBindingJudge = (ref: string, media: string) => 'same' | 'changed' | 'unknown'

/**
 * Why a compiled shot no longer matches what it was compiled from, or nothing. Only the facts the
 * caller passes are judged: a caller without assets or style simply does not judge those.
 * A node compiled before inputs were recorded has nothing to compare and is never reported.
 */
export const shotCompileStaleness = (
  recorded: ShotCompileInputs | undefined,
  current: {
    shot?: { body: string; duration?: { kind: string; seconds?: number } | undefined; title?: string | undefined; continues?: { shotId: string } | undefined } | undefined
    assets?: readonly CompileInputAsset[] | undefined
    /** The compiler's own binding rule over full assets; pass it whenever the caller has them. */
    bindingChanged?: ReferenceBindingJudge | undefined
    style?: string | undefined
    /** What the shot would take from the reference now; pass it (even undefined) to judge it. */
    referenceVideo?: string | undefined
    /** Whether shot continuity is on where the shot is compiled; pass it (with the shot) to judge continuation. */
    continuity?: boolean | undefined
    /**
     * Whether the node reads the last frame of the shot it was compiled to continue (see readsLastFrameOf);
     * pass it to judge whether that continuation is linked.
     */
    continuationLinked?: boolean | undefined
  },
): ShotStaleReason[] => {
  if (!recorded) return []
  const reasons: ShotStaleReason[] = []
  if (current.shot && shotTextDigest(current.shot) !== recorded.shot) reasons.push('shot_changed')
  if (current.assets && recorded.refs.some(entry => referenceChanged(entry, current.assets!, current.bindingChanged))) reasons.push('reference_changed')
  if ('style' in current && (current.style ?? undefined) !== (recorded.style ?? undefined)) reasons.push('style_changed')
  if ('referenceVideo' in current && (current.referenceVideo ?? undefined) !== (recorded.referenceVideo ?? undefined)) reasons.push('reference_video_changed')
  if ('continuity' in current && current.shot) {
    const expected = current.continuity ? current.shot.continues?.shotId : undefined
    if ((expected ?? undefined) !== (recorded.continues ?? undefined)) reasons.push('continuity_changed')
  }
  // Compiled with the continued shot's last frame as image 1, yet not reading it: the prompt's image numbers are one off.
  if (recorded.continues && current.continuationLinked === false && !reasons.includes('continuity_changed')) reasons.push('continuation_unlinked')
  return reasons
}
