import { z } from 'zod'
import { StoryAssetTypeSchema, StoryAssetProductionContextSchema, AssetReferenceRequirementSchema, ScenePopulationSchema } from '@mina/contracts/modules/story-assets'
import { EpisodeAssetUsageSchema } from '@mina/contracts/modules/series/episode-asset'

import { jsonProtocolParser } from '../../../core/runtime/json-protocol'
import { normalizeExtractionIdentifiers, extractionReferenceErrors } from './extraction-references'
import { AssetFactsSchema, factsToExtraction, reconcileAssetFacts, type ExtractionInventoryAsset } from './asset-facts'
import { parseJsonValue } from '../../../../../lib/ai/json-output'
import { extractionIssues, orderExtractionStates } from './extraction-validation'

const attributeValue = z.unknown()
export const MAX_EXTRACTION_DELTA_ITEMS = 80

// Model-local identifiers are opaque. Convert them together after parsing,
// before applying the persisted asset/state identifier constraints.
const localRef = z.string().trim().min(1).max(160)
const localState = z.string().trim().min(1).max(120)
const extractionPopulation = ScenePopulationSchema.extend({
  subjects: z.array(z.object({ assetRef: localRef, stateKey: localState.optional(),
    placement: z.string().trim().max(1_000).optional() })).max(80).optional(),
})
const extractionReference = AssetReferenceRequirementSchema.extend({ population: extractionPopulation.optional() })
const extractionProductionContext = StoryAssetProductionContextSchema.omit({ renderRecipes: true }).extend({
  population: extractionPopulation.optional(), references: z.array(extractionReference).max(30).optional(),
})

export const ExtractedEntitySchema = z.object({
  tempRef: localRef.optional(),
  baseProductionContext: extractionProductionContext.optional(),
  aliases: z.array(z.string().trim().min(1).max(160)).max(80).default([]),
  assetType: StoryAssetTypeSchema,
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(10_000),
  attributes: z.record(z.string(), attributeValue).optional(),
})

export const ExistingAssetUpdateSchema = z.object({
  refKey: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(10_000),
})

export const AssetStateChangeSchema = z.object({
  action: z.enum(['reuse', 'update', 'create']).optional(),
  productionContext: extractionProductionContext.optional(),
  refKey: z.string().trim().min(1).max(160),
  stateKey: z.string().trim().min(1).max(300),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(10_000),
  inheritsFrom: z.string().trim().min(1).max(160).optional(),
})

export const IdentityLinkSchema = z.object({
  alias: z.string().trim().min(1).max(160),
  existingRefKey: z.string().trim().min(1).max(160),
  reason: z.string().trim().min(1).max(1_000),
})

/**
 * The extraction output protocol: a delta against the manifest, never
 * a full re-listing. `mentions` records existing assets that appear
 * unchanged; `unresolved` records mentions too ambiguous to act on.
 */
export const EntityExtractionSchema = z.object({
  referenceRequests: z.array(extractionReference.extend({ refKey: z.string().min(1).max(160),
    stateKey: z.string().min(1).max(120) })).max(100).optional(),
  usages: z.array(EpisodeAssetUsageSchema.omit({ variantId: true }).extend({
    refKey: z.string().min(1).max(160), stateKey: z.string().min(1).max(120),
  })).max(300).optional(),
  identityLinks: z.array(IdentityLinkSchema).max(MAX_EXTRACTION_DELTA_ITEMS).default([]),
  newEntities: z.array(ExtractedEntitySchema).max(MAX_EXTRACTION_DELTA_ITEMS).default([]),
  updates: z.array(ExistingAssetUpdateSchema).max(MAX_EXTRACTION_DELTA_ITEMS).default([]),
  stateChanges: z.array(AssetStateChangeSchema).max(MAX_EXTRACTION_DELTA_ITEMS).default([]),
  mentions: z.array(z.string().trim().min(1).max(160)).max(80).default([]),
  unresolved: z.array(z.string().trim().min(1).max(300)).max(40).default([]),
})

export const ImageVariantSchema = z.object({
  faceVisibility: z.string().trim().min(1).max(120).optional(),
  framing: z.string().trim().min(1).max(120).optional(),
  key: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  prompt: z.string().trim().min(1).max(8_000),
  tags: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  negativePrompt: z.string().trim().max(2_000).optional(),
  viewAngle: z.string().trim().min(1).max(120).optional(),
})

/** One asset's image-generation prompt plan (base prompt + variants). */
export const AssetImagePlanSchema = z.object({
  prompt: z.string().trim().min(1).max(8_000),
  negativePrompt: z.string().trim().max(2_000).optional(),
  /** Reference shots (R numbers) whose stills become input images of this picture, in order; none: drawn from text. */
  referenceShots: z.array(z.number().int().positive()).max(8).optional()
    .describe('Shot numbers of the offered reference stills to use as input images, in the order they become image 1, image 2…; omit to draw from text alone'),
  variants: z.array(ImageVariantSchema).max(6).default([]),
})

export type AssetImagePlan = z.infer<typeof AssetImagePlanSchema>
export type EntityExtraction = z.infer<typeof EntityExtractionSchema>
export type ExtractedEntity = z.infer<typeof ExtractedEntitySchema>
export type ImageVariant = z.infer<typeof ImageVariantSchema>

const parseExtractionJson = jsonProtocolParser(EntityExtractionSchema)
const parseFacts = jsonProtocolParser(AssetFactsSchema)
export const parseEntityExtraction = Object.assign((raw: string, inventory: readonly ExtractionInventoryAsset[] = []) => {
  const json = parseJsonValue(raw)
  const facts = json.ok && json.value && typeof json.value === 'object' && 'assets' in json.value ? parseFacts(raw) : undefined
  const parsed = facts ? facts.ok ? { ok: true as const, value: factsToExtraction({ ...facts.value, assets: reconcileAssetFacts(facts.value.assets, inventory) }, inventory) } : facts : parseExtractionJson(raw)
  if (!parsed.ok) return parsed
  const refs = parsed.value.newEntities.flatMap(entity => entity.tempRef ? [entity.tempRef] : [])
  if (new Set(refs).size !== refs.length) return { ok: false as const, errors: ['newEntities.tempRef must uniquely identify one declared asset.'] }
  return { ok: true as const, value: normalizeExtractionIdentifiers(parsed.value) }
}, { outputSchema: AssetFactsSchema })

export const extractionParserForAssets = (assets: ExtractionInventoryAsset[]) => Object.assign((raw: string) => {
  const parsed = parseEntityExtraction(raw, assets)
  if (!parsed.ok) return parsed
  const errors = [...extractionReferenceErrors(parsed.value, assets),
    ...extractionIssues(parsed.value, assets).map(issue => `${issue.path}: ${issue.message}`)]
  return errors.length ? { ok: false as const, errors } : { ok: true as const, value: orderExtractionStates(parsed.value) }
}, { outputSchema: AssetFactsSchema })
/** Read old variants, but new calls produce exactly one prompt for the server-selected target. */
export const parseAssetImagePlan = Object.assign(jsonProtocolParser(AssetImagePlanSchema), {
  outputSchema: AssetImagePlanSchema.pick({ prompt: true, negativePrompt: true, referenceShots: true }),
})
