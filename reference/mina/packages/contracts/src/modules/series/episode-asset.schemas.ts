import { z } from 'zod'

import { StoryAssetSchema, AssetRequirementEvidenceSchema } from '../story-assets/story-asset.schemas'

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
