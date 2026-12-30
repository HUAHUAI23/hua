import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import { assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, assetStateBinding, imageMatchesAssetReference,
  type AssetReferenceRequirement, type StoryAsset, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import { episodeAssetStateIds, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

export interface AssetImageTarget {
  asset: StoryAsset
  variant: StoryAssetVariant
  reference: AssetReferenceRequirement
  revision?: string
  /** Why it was selected: told with the plan, so whoever reads it knows what the new image is for. */
  reason?: string
}
export interface SelectAssetImageTargetsInput {
  assets: StoryAsset[]
  canvasIdentityKeys: Set<string> | undefined
  canvasNodes?: WorkflowCanvasNode[]
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  touchedAssetRefs: ReadonlySet<string>
  touchedVariantRefs: ReadonlySet<string>
  usedAssetRefs: ReadonlySet<string>
  requestedRenderKeys?: ReadonlyMap<string, readonly string[]>
  remakeRevision?: string
  styleRevision?: string
  onDecision?: (decision: { assetRef: string; variantRef: string; renderKey: string; reason: string; selected: boolean }) => void
}

export function findAssetReferenceCanvasNode(asset: StoryAsset, variant: StoryAssetVariant,
  reference: AssetReferenceRequirement, nodes: readonly WorkflowCanvasNode[] | undefined, styleRevision?: string) {
  return nodes?.find(node => {
    if (node.data.nodeType !== 'image_generation') return false
    const binding = node.data.config.assetBinding
    if (!binding || binding.request?.resultPolicy === 'candidate') return false
    if (reference.renderKey === assetAnchorRenderKey(asset.assetType) && binding.isPrimary === false) return false
    return binding.variantId === variant.id && imageMatchesAssetReference(asset, variant, reference,
      { variantId: binding.variantId, ...(binding.profile ? { profile: binding.profile } : {}) }, styleRevision)
  })
}

/** Exact reference coverage; a state's inherited source image is visited before its consumers. */
export function selectAssetImageTargets(input: SelectAssetImageTargetsInput): AssetImageTarget[] {
  const result: AssetImageTarget[] = []
  const requested: Array<{ asset: StoryAsset; variant: StoryAssetVariant; reference: AssetReferenceRequirement }> = []
  for (const asset of input.assets) {
    const exact = asset.variants.filter(variant => input.touchedVariantRefs.has(variant.refKey))
    if (!exact.length && !input.usedAssetRefs.has(asset.refKey) && !input.touchedAssetRefs.has(asset.refKey)) continue
    const usages = input.episodeUsagesByAssetId?.get(asset.id) ?? []
    const stateIds = episodeAssetStateIds(asset, usages)
    const variants = exact.length ? exact : asset.variants.filter(variant => stateIds.includes(variant.id))
    for (const variant of variants) {
      const keys = input.requestedRenderKeys?.get(variant.id) ?? []
      // A catalogue can describe many angles. Without a selected view only the main picture is needed.
      const views = keys.length ? keys : [assetAnchorRenderKey(asset.assetType)]
      for (const reference of assetReferenceRequirements(asset, variant).filter(ref => views.includes(ref.renderKey))) requested.push({ asset, variant, reference })
    }
  }
  const requestedKeys = new Set(requested.map(target => planItemIdentityKey({ kind: 'asset_variant', variantId: target.variant.id, renderKey: target.reference.renderKey })))
  const visited = new Set<string>()
  const visit = (asset: StoryAsset, variant: StoryAssetVariant, reference: AssetReferenceRequirement, dependency = false) => {
    const key = planItemIdentityKey({ kind: 'asset_variant', variantId: variant.id, renderKey: reference.renderKey })
    if (visited.has(key)) return
    visited.add(key)
    const force = requestedKeys.has(key) && Boolean(input.remakeRevision)
    const revision = assetReferenceRevision(asset, variant, reference.renderKey)
    const bound = assetStateBinding(asset, variant, { renderKey: reference.renderKey, styleRevision: input.styleRevision })
    const anchorKey = assetAnchorRenderKey(asset.assetType)
    const primary = reference.renderKey === anchorKey
    const earlierStyleOnly = !force && bound?.outdated.length === 1 && bound.outdated.includes('style')
    // A default fill never replaces a usable image. A requested supplementary brief
    // may have changed, in which case the new result is an independent picture.
    const hasImage = !!bound && (primary || !bound.outdated.length)
    const node = findAssetReferenceCanvasNode(asset, variant, reference, input.canvasNodes, dependency ? undefined : input.styleRevision)
    const hasNode = Boolean(node) || (input.canvasNodes === undefined && input.canvasIdentityKeys?.has(key))
    const directlyRequested = input.touchedVariantRefs.has(variant.refKey) || input.touchedAssetRefs.has(asset.refKey)
    const canvasUnknown = input.canvasNodes === undefined && input.canvasIdentityKeys === undefined
    const selected = force || (!hasImage && !earlierStyleOnly && !hasNode && (dependency || directlyRequested || !canvasUnknown))
    const reason = earlierStyleOnly ? 'earlier_style_image_kept' : !selected && !hasImage && !hasNode ? 'canvas_unavailable_gap_unverified' : force ? 'explicit_remake' : hasImage ? 'matching_image_exists' : hasNode ? 'live_reference_node_exists'
      : dependency ? 'missing_inheritance_reference'
      : input.requestedRenderKeys?.get(variant.id)?.includes(reference.renderKey) ? 'requested_reference' : 'required_reference_missing_or_stale'
    input.onDecision?.({ assetRef: asset.refKey, variantRef: variant.refKey, renderKey: reference.renderKey, reason, selected })
    if (!selected) return
    const source = reference.renderKey !== anchorKey ? variant : !variant.isDefault
      ? asset.variants.find(item => item.id === variant.inheritsFromVariantId) ?? asset.variants.find(item => item.isDefault) : undefined
    if (source && (source.id !== variant.id || reference.renderKey !== anchorKey)) {
      const anchor = assetReferenceRequirements(asset, source).find(item => item.renderKey === anchorKey)!
      visit(asset, source, anchor, true)
    }
    const stale = Boolean(bound)
      || input.canvasNodes?.some(node => node.data.nodeType === 'image_generation' && node.data.config.assetBinding?.variantId === variant.id &&
        (node.data.config.assetBinding.profile?.renderKey ?? anchorKey) === reference.renderKey)
    result.push({ asset, variant, reference, reason: stale && reason === 'required_reference_missing_or_stale' ? 'existing_image_outdated' : reason,
      ...(force ? { revision: input.remakeRevision! } : stale ? { revision: `${revision}-${input.styleRevision ?? 'unknown-style'}` } : {}) })
  }
  for (const target of requested) visit(target.asset, target.variant, target.reference)
  return result
}
