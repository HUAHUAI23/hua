import { NO_IMAGE_MEDIA } from './shot-compile-inputs'
import { z } from 'zod'

import { assetAnchorRenderKey, assetStateBinding, assetReferenceRequirements, type StoryAsset, type StoryAssetImage, type StoryAssetVariant, type AssetImageOutdatedReason, StoryAssetSchema, AssetRequirementEvidenceSchema } from '../story-assets/story-asset.schemas'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

/**
 * Usage membership, not ownership: assets stay project-scoped, this
 * only answers "which assets does this episode use" and powers the
 * episode assets view's current-episode/all switch.
 */
export const EpisodeAssetSourceSchema = z.enum(['extracted', 'manual'])

export const EpisodeAssetUsageSchema = z.object({
  variantId: id,
  segmentKey: z.string().trim().min(1).max(160).optional(),
  shotId: id.optional(),
  renderKeys: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  evidence: AssetRequirementEvidenceSchema.optional(),
})

export const EpisodeAssetLinkSchema = z.object({
  episodeId: id,
  storyAssetId: id,
  usages: z.array(EpisodeAssetUsageSchema).max(300).optional(),
  source: EpisodeAssetSourceSchema,
  createdAt: isoDateTime,
})

export const EpisodeAssetItemSchema = z.object({
  asset: StoryAssetSchema,
  source: EpisodeAssetSourceSchema,
  usages: z.array(EpisodeAssetUsageSchema).max(300).optional(),
})

export const EpisodeAssetListResponseSchema = z.object({
  items: z.array(EpisodeAssetItemSchema),
})

export const EpisodeAssetParamsSchema = z.object({
  id,
  assetId: id,
})

export const EpisodeAssetMembershipResponseSchema = z.object({
  success: z.literal(true),
})

export const EpisodeAssetUsagesRequestSchema = z.object({ usages: z.array(EpisodeAssetUsageSchema).max(300) })
export type EpisodeAssetUsage = z.infer<typeof EpisodeAssetUsageSchema>

/** Idempotent, additive usage recording; another state's use is never silently erased. */
export function mergeEpisodeAssetUsages(current: readonly EpisodeAssetUsage[], additions: readonly EpisodeAssetUsage[]): EpisodeAssetUsage[] {
  const byKey = new Map<string, EpisodeAssetUsage>()
  for (const usage of [...current, ...additions]) {
    const key = JSON.stringify([usage.variantId, usage.segmentKey ?? '', usage.shotId ?? ''])
    const previous = byKey.get(key)
    byKey.set(key, { ...previous, ...usage,
      ...(previous?.renderKeys || usage.renderKeys ? { renderKeys: [...new Set([...(previous?.renderKeys ?? []), ...(usage.renderKeys ?? [])])] } : {}),
    })
  }
  return [...byKey.values()]
}

/**
 * The states an episode uses of one asset: every state its usage records name,
 * in recorded order, or — with no records — the asset's default state. This is
 * the single answer the UI, readiness, extraction and video compilation share.
 */
export function episodeAssetStateIds(asset: { variants: ReadonlyArray<{ id: string; isDefault: boolean }> }, usages: readonly EpisodeAssetUsage[] | undefined): string[] {
  if (usages?.length) return [...new Set(usages.map(usage => usage.variantId))]
  const fallback = asset.variants.find(variant => variant.isDefault) ?? asset.variants[0]
  return fallback ? [fallback.id] : []
}

export type EpisodeAssetItem = z.infer<typeof EpisodeAssetItemSchema>
export type EpisodeAssetLink = z.infer<typeof EpisodeAssetLinkSchema>
export type EpisodeAssetListResponse = z.infer<typeof EpisodeAssetListResponseSchema>
export type EpisodeAssetMembershipResponse = z.infer<typeof EpisodeAssetMembershipResponseSchema>
export type EpisodeAssetSource = z.infer<typeof EpisodeAssetSourceSchema>

export interface ResolveAssetImageContext {
  /** A director-selected variant, for an explicit @var_ token. */
  explicitVariantId?: string
  /** Empty outside an episode host; keyed by every asset linked to the episode. */
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  shotId?: string
  renderKey?: string
  styleRevision?: string
}

export interface ResolvedAssetImage {
  asset: StoryAsset
  image: StoryAssetImage | undefined
  variant?: StoryAssetVariant
  /** A non-anchor view requested for this shot, even if its image is still missing. */
  renderKey?: string
  /** The episode uses several states of this asset and nothing named one for this shot. */
  ambiguousState?: boolean
  /** What about the bound image is older than its state is now; absent when it is current. */
  outdated?: AssetImageOutdatedReason[]
}

/**
 * Resolve structured bindings only. Prose must not select a state/view or create a missing-image requirement.
 * A state stands for its default image (primary if chosen); a specific other image is bound only through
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
  const renderKey = context.renderKey
  const view = renderKey && renderKey !== assetAnchorRenderKey(asset.assetType) ? renderKey : undefined
  if (view && !assetReferenceRequirements(asset, variant).some(ref => ref.renderKey === view)) return { ...resolved, renderKey: view, image: undefined }
  // An outdated image is still the image the state has: it is bound, and what is older about it travels as a fact.
  const binding = assetStateBinding(asset, variant, { styleRevision: context.styleRevision, renderKey: view })
  return { ...resolved, ...(view ? { renderKey: view } : {}), image: binding?.image, ...(binding?.outdated.length ? { outdated: binding.outdated } : {}) }
}

// Resolve dynamic state/asset refs the same way for Web, Agent and the compiler.
// Exact @img references are never redirected when someone switches the primary.
export function shotVisualResolver(assets: readonly StoryAsset[], styleRevision: string,
  episodeUsagesByAssetId: ReadonlyMap<string, readonly EpisodeAssetUsage[]>) {
  const index = new Map<string, { asset: StoryAsset; explicitVariantId?: string }>()
  for (const asset of assets) {
    index.set(asset.refKey, { asset })
    for (const state of asset.variants) index.set(state.refKey, { asset, explicitVariantId: state.id })
  }
  return (shotId: string, ref: string) => {
    const found = index.get(ref)
    if (!found) return
    const selected = resolveAssetImage(found.asset, { episodeUsagesByAssetId, shotId, styleRevision,
      ...(found.explicitVariantId ? { explicitVariantId: found.explicitVariantId } : {}) })
    return { ref: selected.variant?.refKey ?? ref, media: selected.image?.mediaObjectId ?? NO_IMAGE_MEDIA }
  }
}
