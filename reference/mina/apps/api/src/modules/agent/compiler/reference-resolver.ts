import { episodeAssetStateIds, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import { extractReferences } from './reference-grammar'
import type {
  AssetImageBinding,
  AssetVoiceBinding,
  CompileUploadReference,
  PrimaryAssetImage,
  ResolvedPromptReference,
} from './compiler-types'
import { addAdjustment, addBlockedRef, addIssue } from './compile-report'
import type { CompileReport } from '@mina/contracts/modules/agent/plan-graph'
import { assetAnchorRenderKey, assetImageOutdatedReasons, assetStateBinding, assetReferenceRequirements, type AssetImageOutdatedReason, type StoryAsset, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'

interface ResolveReferencesInput {
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  shotId?: string
  styleRevision?: string
  report: CompileReport
  storyAssets: StoryAsset[]
  text: string
  uploads?: CompileUploadReference[]
}

interface ResolveReferencesOutput {
  promptRefs: ResolvedPromptReference[]
  text: string
}

export interface ResolveAssetImageContext {
  /** A director-selected variant, for an explicit @var_ token. */
  explicitVariantId?: string
  /** Empty outside an episode host; keyed by every asset linked to the episode. */
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  shotId?: string
  renderKey?: string
  styleRevision?: string
}

export interface ResolvedAssetImage extends PrimaryAssetImage {
  variant?: StoryAssetVariant
  /** The episode uses several states of this asset and nothing named one for this shot. */
  ambiguousState?: boolean
  /** What about the bound image is older than its state is now; absent when it is current. */
  outdated?: AssetImageOutdatedReason[]
}

/**
 * Resolve structured bindings only. Prose must not select a state/view or create a missing-image requirement.
 * A state stands for its default image (primary while current); a specific other image is bound only through
 * an explicit @img, or a planned non-anchor view registered for this shot.
 */
export const resolveAssetImage = (asset: StoryAsset, context: ResolveAssetImageContext): ResolvedAssetImage => {
  const episodeUsages = context.episodeUsagesByAssetId?.get(asset.id)
  const usages = episodeUsages?.filter(usage => context.shotId && usage.shotId === context.shotId) ?? []
  const shotStates = [...new Set(usages.map(usage => usage.variantId))]
  const explicitId = context.explicitVariantId ?? (shotStates.length === 1 ? shotStates[0] : undefined)
  if (explicitId && !asset.variants.some(variant => variant.id === explicitId)) return { asset, image: undefined }
  // The same states the episode's usage records show the user: every recorded
  // state, or the default state when there are none.
  const episodeStates = episodeUsages ? episodeAssetStateIds(asset, episodeUsages)
    .flatMap(id => asset.variants.filter(variant => variant.id === id)) : []
  const variant = asset.variants.find(variant => variant.id === explicitId)
    ?? episodeStates[0]
    ?? asset.variants.find(variant => variant.isDefault)
  const ambiguousState = !explicitId && episodeStates.length > 1
  if (!variant) return { asset, image: asset.images.find(image => image.isPrimary) ?? asset.images[0] }
  const resolved = { asset, variant, ...(ambiguousState ? { ambiguousState } : {}) }
  const renderKey = context.renderKey ?? (usages.length === 1 && usages[0]!.renderKeys?.length === 1 ? usages[0]!.renderKeys![0] : undefined)
  const view = renderKey && renderKey !== assetAnchorRenderKey(asset.assetType) ? renderKey : undefined
  if (view && !assetReferenceRequirements(asset, variant).some(ref => ref.renderKey === view)) return { ...resolved, image: undefined }
  // An outdated image is still the image the state has: it is bound, and what is older about it travels as a fact.
  const binding = assetStateBinding(asset, variant, { styleRevision: context.styleRevision, renderKey: view })
  return { ...resolved, image: binding?.image, ...(binding?.outdated.length ? { outdated: binding.outdated } : {}) }
}

const buildIndexes = (storyAssets: StoryAsset[], uploads: CompileUploadReference[] = []) => {
  const images = new Map<string, AssetImageBinding>()
  const voices = new Map<string, AssetVoiceBinding>()
  const assets = new Map<string, StoryAsset>()
  const variants = new Map<string, { asset: StoryAsset; variant: StoryAssetVariant }>()
  const uploadsByRef = new Map<string, CompileUploadReference>()

  for (const asset of storyAssets) {
    assets.set(asset.refKey, asset)
    for (const variant of asset.variants) {
      variants.set(variant.refKey, { asset, variant })
    }
    for (const image of asset.images) {
      images.set(image.refKey, { asset, image })
    }
    for (const voice of asset.voices) {
      voices.set(voice.refKey, { asset, voice })
    }
  }
  for (const upload of uploads) {
    uploadsByRef.set(upload.refKey, upload)
  }
  return {
    assets,
    images,
    uploadsByRef,
    variants,
    voices,
  }
}

/** Explicit refs in source text must be known too; a generated prompt cannot hide a stale source ref. */
export const unknownReferenceKeys = (
  text: string,
  storyAssets: StoryAsset[],
  uploads: CompileUploadReference[] = [],
): string[] => {
  const indexes = buildIndexes(storyAssets, uploads)
  return [...new Set(extractReferences(text).flatMap(reference => {
    const known = reference.kind === 'image' ? indexes.images.has(reference.refKey)
      : reference.kind === 'voice' ? indexes.voices.has(reference.refKey)
        : reference.kind === 'upload' ? indexes.uploadsByRef.has(reference.refKey)
          : reference.kind === 'variant' ? indexes.variants.has(reference.refKey)
            : indexes.assets.has(reference.refKey)
    return known ? [] : [reference.refKey]
  }))]
}

const replaceRanges = (
  text: string,
  ranges: Array<{ end: number; replacement: string; start: number }>,
): string => {
  if (ranges.length === 0) {
    return text
  }
  let cursor = 0
  let result = ''
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    result += text.slice(cursor, range.start)
    result += range.replacement
    cursor = range.end
  }
  result += text.slice(cursor)
  return result
}

const mediaReference = (input: {
  asset?: StoryAsset
  firstStart: number
  kind: 'visual' | 'audio' | 'video'
  label: string
  mediaObjectId?: string
  outdated?: AssetImageOutdatedReason[] | undefined
  refKey: string
}): ResolvedPromptReference => ({
  ...(input.asset ? { asset: input.asset } : {}),
  ...(input.outdated?.length ? { imageOutdated: input.outdated } : {}),
  firstStart: input.firstStart,
  kind: input.kind,
  label: input.label,
  ...(input.mediaObjectId ? { mediaObjectId: input.mediaObjectId } : {}),
  refKey: input.refKey,
  source: input.mediaObjectId
    ? { type: 'media_object', mediaObjectId: input.mediaObjectId }
    : { type: 'placeholder', label: input.label },
})

export const resolveReferences = (input: ResolveReferencesInput): ResolveReferencesOutput => {
  const indexes = buildIndexes(input.storyAssets, input.uploads)
  const extracted = extractReferences(input.text)
  const removals: Array<{ end: number; replacement: string; start: number }> = []
  const refs = new Map<string, ResolvedPromptReference>()
  const upsertRef = (ref: ResolvedPromptReference) => {
    const existing = refs.get(ref.refKey)
    if (!existing || ref.firstStart < existing.firstStart) {
      refs.set(ref.refKey, ref)
    }
  }

  for (const extractedRef of extracted) {
    if (extractedRef.kind === 'image') {
      const binding = indexes.images.get(extractedRef.refKey)
      if (binding) {
        const variant = binding.asset.variants.find(item => item.id === binding.image.variantId)
        upsertRef(mediaReference({
          asset: binding.asset,
          firstStart: extractedRef.start,
          kind: 'visual',
          label: binding.asset.name,
          mediaObjectId: binding.image.mediaObjectId,
          ...(variant ? { outdated: assetImageOutdatedReasons(binding.asset, variant, binding.image, { styleRevision: input.styleRevision }) } : {}),
          refKey: extractedRef.refKey,
        }))
        continue
      }
    }

    if (extractedRef.kind === 'voice') {
      const binding = indexes.voices.get(extractedRef.refKey)
      if (binding) {
        upsertRef(mediaReference({
          asset: binding.asset,
          firstStart: extractedRef.start,
          kind: 'audio',
          label: binding.asset.name,
          mediaObjectId: binding.voice.mediaObjectId,
          refKey: extractedRef.refKey,
        }))
        continue
      }
    }

    if (extractedRef.kind === 'upload') {
      const upload = indexes.uploadsByRef.get(extractedRef.refKey)
      if (upload) {
        upsertRef(mediaReference({
          firstStart: extractedRef.start,
          kind: upload.kind === 'audio' ? 'audio' : upload.kind === 'video' ? 'video' : 'visual',
          label: upload.label ?? extractedRef.refKey,
          mediaObjectId: upload.mediaObjectId,
          refKey: extractedRef.refKey,
        }))
        continue
      }
    }

    if (extractedRef.kind === 'variant') {
      const binding = indexes.variants.get(extractedRef.refKey)
      if (binding) {
        const selected = resolveAssetImage(binding.asset, {
          explicitVariantId: binding.variant.id,
          ...(input.styleRevision ? { styleRevision: input.styleRevision } : {}),
          ...(input.episodeUsagesByAssetId ? { episodeUsagesByAssetId: input.episodeUsagesByAssetId } : {}),
          ...(input.shotId ? { shotId: input.shotId } : {}),
        })
        upsertRef(mediaReference({
          asset: binding.asset,
          firstStart: extractedRef.start,
          kind: 'visual',
          label: `${binding.asset.name} · ${binding.variant.title}`,
          ...(selected.image ? { mediaObjectId: selected.image.mediaObjectId } : {}),
          outdated: selected.outdated,
          refKey: extractedRef.refKey,
        }))
        if (!selected.image) {
          addBlockedRef(input.report, {
            expectedKind: 'image',
            label: `${binding.asset.name} · ${binding.variant.title}`,
            refKey: extractedRef.refKey,
          })
        }
        continue
      }
    }

    if (extractedRef.kind === 'character' || extractedRef.kind === 'scene' || extractedRef.kind === 'prop') {
      const asset = indexes.assets.get(extractedRef.refKey)
      if (asset) {
        const image = resolveAssetImage(asset, {
          ...(input.styleRevision ? { styleRevision: input.styleRevision } : {}),
          ...(input.episodeUsagesByAssetId ? { episodeUsagesByAssetId: input.episodeUsagesByAssetId } : {}),
          ...(input.shotId ? { shotId: input.shotId } : {}),
        })
        if (image.ambiguousState && image.variant) input.report.issues.push({
          code: 'episode_state_ambiguous', severity: 'warning',
          message: `This episode uses several states of ${asset.name} and the shot names none; the first recorded state (${image.variant.title}) was used. Reference the intended @var instead.`,
          params: { refKey: asset.refKey, variantRef: image.variant.refKey },
        })
        if (image.image) {
          upsertRef(mediaReference({
            asset,
            firstStart: extractedRef.start,
            kind: 'visual',
            label: asset.name,
            mediaObjectId: image.image.mediaObjectId,
            outdated: image.outdated,
            refKey: extractedRef.refKey,
          }))
        } else {
          upsertRef(mediaReference({
            asset,
            firstStart: extractedRef.start,
            kind: 'visual',
            label: asset.name,
            refKey: extractedRef.refKey,
          }))
        }
        continue
      }
    }

    removals.push({ end: extractedRef.end, replacement: '', start: extractedRef.start })
    addAdjustment(input.report, 'unknown_reference_removed', { refKey: extractedRef.refKey })
    // The model already had a repair round to choose a valid asset (see shotReferenceAdvisories).
    // What remains is dropped so the shot still compiles, and reported so the drop is visible:
    // one stale token must not cost the whole shot.
    if (!input.report.issues.some(issue => issue.code === 'unknown_reference' && issue.params.refKey === extractedRef.refKey)) {
      addIssue(input.report, {
        code: 'unknown_reference',
        message: `@${extractedRef.refKey} does not exist in the available assets or uploads; it was removed from the prompt.`,
        params: { refKey: extractedRef.refKey },
        severity: 'warning',
      })
    }
  }

  // One image is one reference: a second ref that binds the same media object (an @img_ of the
  // state an @prop_ already stands for) is rewritten to the first, so it cannot take a second slot.
  const firstByMedia = new Map<string, ResolvedPromptReference>()
  for (const ref of [...refs.values()].sort((a, b) => a.firstStart - b.firstStart)) {
    if (ref.kind !== 'visual' || ref.source.type !== 'media_object') continue
    const first = firstByMedia.get(ref.source.mediaObjectId)
    if (!first) { firstByMedia.set(ref.source.mediaObjectId, ref); continue }
    refs.delete(ref.refKey)
    for (const occurrence of extracted.filter(item => item.refKey === ref.refKey)) {
      removals.push({ end: occurrence.end, replacement: `@${first.refKey}`, start: occurrence.start })
    }
    addAdjustment(input.report, 'duplicate_reference_merged', { refKey: ref.refKey })
  }

  const text = replaceRanges(input.text, removals)

  for (const ref of refs.values()) {
    if (ref.source.type === 'placeholder') {
      addBlockedRef(input.report, {
        expectedKind: ref.kind === 'audio' ? 'audio' : 'image',
        label: ref.label,
        refKey: ref.refKey,
      })
    }
  }

  return {
    promptRefs: [...refs.values()].sort((a, b) => a.firstStart - b.firstStart),
    text,
  }
}
