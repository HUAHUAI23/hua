/** Resolve stable prompt keys against the Host's scoped, read-only manifest. */
import {
  extractReferences, PlanNodeKeySchema, type CompileReport, type ExtractedReference,
  type PlanBinding, type PlanNodeKey, type ShotId,
} from '@hua/contracts'
import type { AssetDetail, AssetId, AssetImage, AssetVariant, VariantId } from '@hua/story-assets/types'
import { frameMarker } from './settings.ts'
import type { ShotEnvelope } from './envelope.ts'

type MediaId = PlanBinding['mediaObjectId']
type BlockedRef = CompileReport['blockedRefs'][number]
type MediaKind = BlockedRef['expectedKind']
type Variant = Pick<AssetVariant, 'id' | 'refKey' | 'stateKey' | 'title'>
type Image = Pick<AssetImage, 'variantId' | 'refKey' | 'mediaId' | 'isPrimary'>
type Asset = Pick<AssetDetail, 'id' | 'refKey' | 'defaultVariantId'> & {
  readonly variants: readonly Variant[]
  readonly images: readonly Image[]
}

interface ManifestMedia {
  readonly refKey: string
  readonly mediaId: MediaId
  readonly authorized: boolean
}

/** The Host supplies unique keys in the current scope and episode bindings for the current segment. */
export interface ReferenceSnapshot {
  readonly assets: readonly Asset[]
  readonly voices: readonly ManifestMedia[]
  readonly uploads: readonly (ManifestMedia & { readonly kind: MediaKind })[]
  readonly episodeVariantBindings?: readonly {
    readonly assetId: AssetId
    readonly variantId: VariantId
    readonly shotId?: ShotId
  }[]
}

/** Only earlier shots from the same storyboard may supply a continuation frame. */
export interface ShotReferenceInput extends ShotEnvelope {
  readonly shotId: ShotId
  readonly sourceShotBody?: string
  readonly continuesFromShotId?: ShotId
  readonly precedingShotIds: ReadonlySet<ShotId>
}

/** A prompt binding before slot assignment and media deduplication. */
export interface PromptBinding {
  readonly refKey: string
  readonly kind: MediaKind
  readonly source:
    | { readonly type: 'media_object'; readonly mediaId: MediaId }
    | { readonly type: 'shot_output'; readonly shotId: ShotId; readonly role: 'last_frame' }
    | { readonly type: 'plan_node_output'; readonly nodeKey: PlanNodeKey }
}

/** Positions refer to text after removing orphaned @prev and @keyframe markers. */
export interface ResolvedPrompt {
  readonly text: string
  readonly occurrences: readonly ExtractedReference[]
  readonly bindings: readonly PromptBinding[]
}

interface ReferenceIssue {
  readonly code: string
  readonly severity: 'warning' | 'error'
  readonly refKey: string
}

/** Diagnostics cover both prompts, including keys that could not be bound. */
export interface ShotReferences {
  readonly video: ResolvedPrompt
  readonly keyframe?: ResolvedPrompt
  readonly blockedRefs: readonly BlockedRef[]
  readonly issues: readonly ReferenceIssue[]
}

/**
 * @param shotId Stable shot identity within a document.
 * @returns The opening still key shared by the binding and its producer.
 */
export function keyframeKey(shotId: ShotId): PlanNodeKey {
  return PlanNodeKeySchema.parse(`${shotId}-keyframe`)
}

function indexManifest(snapshot: ReferenceSnapshot) {
  const variants = new Map<string, { asset: Asset; variant: Variant }>()
  const images = new Map<string, Image>()
  for (const asset of snapshot.assets) {
    for (const variant of asset.variants) variants.set(variant.refKey, { asset, variant })
    for (const image of asset.images) images.set(image.refKey, image)
  }
  return {
    assets: new Map(snapshot.assets.map(asset => [asset.refKey, asset])),
    images, variants,
    voices: new Map(snapshot.voices.map(voice => [voice.refKey, voice])),
    uploads: new Map(snapshot.uploads.map(upload => [upload.refKey, upload])),
  }
}

function primary(asset: Asset, variantId: VariantId): Image | undefined {
  const images = asset.images.filter(image => image.variantId === variantId)
  return images.find(image => image.isPrimary) ?? images[0]
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase('und')
}

function* promptVariants(asset: Asset, explicit: readonly string[], text: string) {
  for (const key of explicit) {
    const variant = asset.variants.find(item => item.refKey === key)
    if (variant) yield variant.id
  }
  for (const variant of asset.variants) {
    if (variant.stateKey === 'base') continue
    if (text.includes(normalize(variant.stateKey)) || text.includes(normalize(variant.title))) yield variant.id
  }
}

function selectImage(asset: Asset, explicit: readonly string[], text: string, episode?: VariantId): Image | undefined {
  for (const id of promptVariants(asset, explicit, text)) {
    const image = primary(asset, id)
    if (image) return image
  }
  return (episode && primary(asset, episode)) ?? primary(asset, asset.defaultVariantId)
}

function stateText(text: string, refs: readonly ExtractedReference[]): string {
  let start = 0
  let result = ''
  for (const ref of refs) {
    result += text.slice(start, ref.start) + ' '
    start = ref.end
  }
  return normalize((result + text.slice(start)).replace(frameMarker, ' '))
}

function selectionHints(text: string, occurrences: readonly ExtractedReference[]) {
  const explicit = occurrences.filter(ref => ref.kind === 'variant').map(ref => ref.refKey)
  return { explicit, states: stateText(text, occurrences) }
}

/**
 * @param asset Asset mentioned by its asset key in this prompt.
 * @param text One encoded prompt.
 * @returns The intended look before falling back to an available image.
 */
export function requestedPromptVariant(asset: Asset, text: string): VariantId {
  const { explicit, states } = selectionHints(text, extractReferences(text))
  for (const id of promptVariants(asset, explicit, states)) return id
  return asset.defaultVariantId
}

/**
 * @param asset Scoped asset with its current states and images.
 * @param text One storyboard body or first-frame prompt with stable references.
 * @returns The state supplying the asset reference's image, if any.
 */
export function selectedPromptVariant(asset: Asset, text: string): VariantId | undefined {
  const occurrences = extractReferences(text)
  if (!occurrences.some(ref => ref.refKey === asset.refKey)) return undefined
  const { explicit, states } = selectionHints(text, occurrences)
  return selectImage(asset, explicit, states)?.variantId
}

/**
 * @param input Parsed production prompts and their storyboard context.
 * @param snapshot Asset images and explicitly authorized media from the Host.
 * @returns Separate ordered bindings for the video and its optional still, plus unresolved keys.
 */
export function resolveShotReferences(input: ShotReferenceInput, snapshot: ReferenceSnapshot): ShotReferences {
  const index = indexManifest(snapshot)
  const episodes = snapshot.episodeVariantBindings ?? []
  const issues: ReferenceIssue[] = []
  const blockedRefs = new Map<string, BlockedRef>()
  const leading: PromptBinding[] = []
  const previous = input.continuesFromShotId
  if (previous) {
    if (previous === input.shotId || !input.precedingShotIds.has(previous)) {
      issues.push({ code: 'missing_predecessor', severity: 'error', refKey: previous })
    } else {
      leading.push({ refKey: 'prev', kind: 'image', source: { type: 'shot_output', shotId: previous, role: 'last_frame' } })
    }
  }
  if (input.keyframe) {
    const nodeKey = keyframeKey(input.shotId)
    leading.push({ refKey: 'keyframe', kind: 'image', source: { type: 'plan_node_output', nodeKey } })
  }

  function resolvePrompt(raw: string, bindings: PromptBinding[]): ResolvedPrompt {
    const text = raw.replace(frameMarker, (token, key: string) =>
      bindings.some(binding => binding.refKey === key) ? token : '').trim()
    const occurrences = extractReferences(text)
    const { explicit, states } = selectionHints(text, occurrences)
    const seen = new Set<string>()
    for (const { refKey, kind } of occurrences) {
      if (seen.has(refKey)) continue
      seen.add(refKey)
      let mediaId: MediaId | undefined
      let expectedKind: MediaKind = 'image'
      let reason = 'unknown_reference'
      if (kind === 'voice' || kind === 'upload') {
        const upload = kind === 'upload' ? index.uploads.get(refKey) : undefined
        const entry = kind === 'voice' ? index.voices.get(refKey) : upload
        expectedKind = kind === 'voice' ? 'audio' : upload?.kind ?? 'image'
        if (entry?.authorized) mediaId = entry.mediaId
        else if (entry) reason = `unauthorized_${kind}`
      } else if (kind === 'image') {
        mediaId = index.images.get(refKey)?.mediaId
      } else if (kind === 'variant') {
        const match = index.variants.get(refKey)
        if (match) {
          mediaId = primary(match.asset, match.variant.id)?.mediaId
          reason = 'reference_without_image'
        }
      } else {
        const asset = index.assets.get(refKey)
        if (asset) {
          const hints = episodes.filter(item => item.assetId === asset.id)
          const episode = hints.find(item => item.shotId === input.shotId) ?? hints.find(item => !item.shotId)
          mediaId = selectImage(asset, explicit, states, episode?.variantId)?.mediaId
          if (!mediaId) {
            issues.push({ code: 'reference_without_image', severity: 'warning', refKey })
            continue
          }
        }
      }
      if (mediaId) {
        bindings.push({ refKey, kind: expectedKind, source: { type: 'media_object', mediaId } })
      } else if (!blockedRefs.has(refKey)) {
        blockedRefs.set(refKey, { refKey, expectedKind, reason })
        issues.push({ code: reason, severity: 'error', refKey })
      }
    }
    return { text, occurrences, bindings }
  }

  const video = resolvePrompt(input.body, leading)
  const keyframe = input.keyframe && resolvePrompt(input.keyframe.prompt, [])
  const sourceKeys = new Set(extractReferences(input.sourceShotBody ?? '').map(ref => ref.refKey))
  const chosen = new Set([...video.bindings, ...keyframe?.bindings ?? []].map(binding => binding.refKey))
  for (const asset of snapshot.assets) {
    const named = asset.variants.filter(variant => sourceKeys.has(variant.refKey))
    const expected = named.length ? named.map(variant => variant.id) : episodes
      .filter(item => item.assetId === asset.id && item.shotId === input.shotId).map(item => item.variantId)
    const selected = asset.variants.filter(variant => chosen.has(variant.refKey))
    if (expected.length && selected[0] && !selected.some(variant => expected.includes(variant.id))) {
      issues.push({ code: 'state_substituted', severity: 'warning', refKey: selected[0].refKey })
    }
  }
  return { video, ...(keyframe && { keyframe }), issues, blockedRefs: [...blockedRefs.values()] }
}
