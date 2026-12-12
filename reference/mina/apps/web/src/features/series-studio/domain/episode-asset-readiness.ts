import { episodeAssetStateIds, type EpisodeAssetItem } from '@mina/contracts/modules/series/episode-asset'
import { assetAnchorRenderKey, assetStateBinding, assetStateDefaultImage } from '@mina/contracts/modules/story-assets'

export interface EpisodeAssetReferenceIssue {
  kind: 'missing_state' | 'missing_image' | 'review_image'
  assetId: string
  variantId: string | undefined
  title: string
  targetId?: string
  variantRef?: string
  renderKey?: string
}

const requiredVariantIds = (item: EpisodeAssetItem) => episodeAssetStateIds(item.asset, item.usages)

/**
 * A state the episode uses is ready when it has an image it can stand for: a
 * current one, or else the image it has, made before a later change. That
 * older image is still bound (docs/design/agent-plaza/35), so it is shown for
 * review as a fact and never counts as missing. Additional planned views are
 * suggestions on the state, never blockers here. Missing states need a human
 * choice, not another paid generation.
 */
export function episodeAssetReferenceIssues(items: readonly EpisodeAssetItem[], styleRevision?: string): EpisodeAssetReferenceIssue[] {
  return items.flatMap(item => requiredVariantIds(item).flatMap((id): EpisodeAssetReferenceIssue[] => {
    const variant = item.asset.variants.find(variant => variant.id === id)
    if (!variant) return [{ kind: 'missing_state', assetId: item.asset.id, variantId: id, title: item.asset.name }]
    const binding = assetStateBinding(item.asset, variant, { styleRevision })
    if (binding && !binding.outdated.length) return []
    const renderKey = assetAnchorRenderKey(item.asset.assetType)
    return [{ kind: binding ? 'review_image' : 'missing_image', assetId: item.asset.id, variantId: id,
      variantRef: variant.refKey, title: `${item.asset.name} · ${variant.title}`,
      renderKey, targetId: `${variant.refKey}#${renderKey}` }]
  }))
}

/** Only actual missing images are sent to the generation chain. */
export function episodeAssetReferenceGaps(items: readonly EpisodeAssetItem[], styleRevision?: string) {
  return episodeAssetReferenceIssues(items, styleRevision).flatMap(issue =>
    issue.kind === 'missing_image' && issue.targetId && issue.variantRef && issue.renderKey
      ? [{ assetId: issue.assetId, variantRef: issue.variantRef, title: issue.title, renderKey: issue.renderKey, targetId: issue.targetId }]
      : [])
}

export function episodeAssetReadiness(items: readonly EpisodeAssetItem[], styleRevision?: string) {
  const issues = episodeAssetReferenceIssues(items, styleRevision).sort((a, b) =>
    JSON.stringify([a.assetId, a.variantId, a.kind]).localeCompare(JSON.stringify([b.assetId, b.variantId, b.kind])))
  const assets = items.map(item => {
    const { asset, usages } = item
    const ids = requiredVariantIds(item)
    const variants = ids.map(id => asset.variants.find(item => item.id === id))
    const images = variants.map(variant => variant ? assetStateDefaultImage(asset, variant, { styleRevision }) : undefined)
    return {
      id: asset.id, updatedAt: asset.updatedAt, usages,
      variants: variants.map((variant, index) => variant ? [variant.id, variant.updatedAt, variant.description, variant.productionContext] : [ids[index]]),
      ready: !issues.some(issue => issue.assetId === asset.id && issue.kind !== 'review_image') && images.length > 0,
      images: images.map(image => image ? [image.id, image.mediaObjectId, image.updatedAt, image.profile] : null),
    }
  }).sort((a, b) => a.id.localeCompare(b.id))
  return { assetCount: assets.length, withImageCount: assets.filter(asset => asset.ready).length, issues,
    revision: JSON.stringify({ assets, issues, styleRevision }) }
}
