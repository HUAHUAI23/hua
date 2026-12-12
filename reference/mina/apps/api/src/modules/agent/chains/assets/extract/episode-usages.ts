import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'

export interface EpisodeUsageAsset {
  id: string
  variants: Array<Pick<StoryAsset['variants'][number], 'id' | 'isDefault' | 'stateKey'>>
}

/** A model usage entry: a state by key plus where the episode uses it. */
export type ExtractedUsage = Omit<EpisodeAssetUsage, 'variantId'> & { stateKey: string }

export interface EpisodeUsageInput {
  asset: EpisodeUsageAsset
  /** The episode's usage records for this asset before this run. */
  existing: readonly EpisodeAssetUsage[]
  /** Usages the run declared for this asset, with scenes/shots and evidence. */
  usages: readonly ExtractedUsage[]
  /** Every state the run named for this asset, created or merely reused. */
  stateKeys: readonly string[]
}

const normalize = (value: string): string => value.trim().toLowerCase()

/**
 * The usage records one extraction run adds for one asset. The records are
 * the episode's single answer to "which states does this episode use", so
 * they are what the user edits and what readiness, the manifest and video
 * compilation read.
 *
 * Declared usages keep their scenes. A state named only in stateChanges is
 * recorded episode-wide, except a habitual "reuse the default" entry: it is
 * dropped when the run or the episode already names a specific state, so a
 * re-run can never put the default look back beside the look the episode
 * actually established.
 */
export const episodeUsagesFromExtraction = (input: EpisodeUsageInput): EpisodeAssetUsage[] => {
  const variantFor = (stateKey: string) => input.asset.variants.find(variant => normalize(variant.stateKey) === normalize(stateKey))
  const declared = input.usages.flatMap(({ stateKey, ...details }) => {
    const variant = variantFor(stateKey)
    return variant ? [{ ...details, variantId: variant.id }] : []
  })
  const named = [...new Set(input.stateKeys.map(normalize))].flatMap(key => variantFor(key) ?? [])
  const specific = [...declared.map(usage => usage.variantId), ...named.filter(variant => !variant.isDefault).map(variant => variant.id),
    ...input.existing.map(usage => usage.variantId)]
    .some(id => !input.asset.variants.find(variant => variant.id === id)?.isDefault)
  const general = named
    .filter(variant => !declared.some(usage => usage.variantId === variant.id))
    .filter(variant => !variant.isDefault || !specific)
    .map(variant => ({ variantId: variant.id }))
  return [...declared, ...general]
}
