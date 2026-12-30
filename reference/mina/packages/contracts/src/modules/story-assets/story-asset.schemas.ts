import { z } from 'zod'

import { TaskDraftConfigSchema } from '../tasks/task.schemas'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)
const attributes = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({})
const assetAlias = z.string().trim().min(1).max(160)
const assetAliases = z.array(assetAlias).max(80).default([])

export const StoryAssetTypeSchema = z.enum(['character', 'scene', 'prop'])

/**
 * The asset boundary story assets live in. A canvas inside a project
 * shares the project scope; a standalone canvas owns a workflow scope.
 */
export const AssetScopeTypeSchema = z.enum(['project', 'workflow'])
export const AssetScopeSchema = z.object({
  type: AssetScopeTypeSchema,
  id,
})

export const CharacterRefKeySchema = z.string().regex(/^char_[a-z0-9][a-z0-9-]*$/)
export const SceneRefKeySchema = z.string().regex(/^scene_[a-z0-9][a-z0-9-]*$/)
export const PropRefKeySchema = z.string().regex(/^prop_[a-z0-9][a-z0-9-]*$/)
export const StoryAssetRefKeySchema = z.union([CharacterRefKeySchema, SceneRefKeySchema, PropRefKeySchema])
export const StoryAssetImageRefKeySchema = z.string().regex(/^img_[a-z0-9][a-z0-9-]*$/)
export const StoryAssetVoiceRefKeySchema = z.string().regex(/^voice_[a-z0-9][a-z0-9-]*$/)
export const StoryAssetVariantRefKeySchema = z.string().regex(/^var_[a-z0-9][a-z0-9-]*$/)
export const StoryAssetVariantStateKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(120)

/** Missing metadata is unknown: old scene images must not become "empty" by migration. */
export const ScenePopulationSchema = z.object({
  mode: z.enum(['unknown', 'empty', 'extras', 'subjects']),
  description: z.string().trim().max(4_000).optional(),
  subjects: z.array(z.object({
    assetRef: StoryAssetRefKeySchema,
    stateKey: StoryAssetVariantStateKeySchema.optional(),
    placement: z.string().trim().max(1_000).optional(),
  })).max(80).optional(),
})

export const AssetRequirementEvidenceSchema = z.object({
  excerpt: z.string().trim().min(1).max(8_000),
  documentId: id.optional(),
  documentVersion: z.number().int().positive().optional(),
  messageId: id.optional(),
})

export const AssetReferenceRequirementSchema = z.object({
  /**
   * Legacy marker, read but no longer written: asset images never compose named identities
   * (person-in-space frames are shot keyframes), so 'composition' carries no dependency.
   */
  kind: z.enum(['spatial', 'composition']).optional(),
  renderKey: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).max(120),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(8_000),
  /** Why this reference is needed for established shots; not a visual constraint or image revision. */
  purpose: z.string().trim().max(2_000).optional(),
  population: ScenePopulationSchema.optional(),
  evidence: AssetRequirementEvidenceSchema.optional(),
})

export const StoryAssetImageProfileSchema = z.object({
  /** Visual details of this image, distinct from the state shared by all its images. */
  description: z.string().trim().max(4_000).optional(),
  renderKey: z.string().trim().min(1).max(120).optional(),
  population: ScenePopulationSchema.optional(),
  /** Content fingerprint of the identity, state, view and style used to produce this image. */
  sourceRevision: z.string().trim().min(1).max(160).optional(),
  styleRevision: z.string().trim().max(160).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).default([]),
})

export const StoryAssetProductionContextSchema = z.object({
  /** What this state's look supplies that its source does not state, for the author to confirm or correct. Empty: nothing. */
  assumed: z.string().trim().max(600).optional(),
  population: ScenePopulationSchema.optional(),
  references: z.array(AssetReferenceRequirementSchema).max(30).optional(),
  evidence: z.array(AssetRequirementEvidenceSchema).max(80).optional(),
  renderRecipes: z.record(z.string().max(120), z.object({
    imageProfile: StoryAssetImageProfileSchema.optional(),
    taskDraft: TaskDraftConfigSchema, referenceMediaObjectIds: z.array(id).max(16).default([]),
  })).optional(),
})

/**
 * Snapshot of the form that produces one state's imagery: seeded by
 * the extract chain when it plans that state, overwritten whenever the
 * user remakes it from the workbench card. Purely a UI seed — task
 * submission still goes through the normal canvas node/task path.
 *
 * A recipe lives on the variant, because a character's palace look and
 * hospital look are different prompts over different base images; the
 * asset-level field remains only so assets recorded before per-state
 * recipes keep seeding their default state.
 */
export const StoryAssetProductionRecipeSchema = z.object({
  imageProfile: StoryAssetImageProfileSchema.optional(),
  taskDraft: TaskDraftConfigSchema,
  referenceMediaObjectIds: z.array(id).max(16).default([]),
})

export const StoryAssetVariantSchema = z.object({
  id,
  storyAssetId: id,
  accountId: id,
  refKey: StoryAssetVariantRefKeySchema,
  stateKey: StoryAssetVariantStateKeySchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(10_000).optional(),
  isDefault: z.boolean(),
  inheritsFromVariantId: id.optional(),
  originEpisodeId: id.optional(),
  productionRecipe: StoryAssetProductionRecipeSchema.optional(),
  productionContext: StoryAssetProductionContextSchema.optional(),
  sortOrder: z.number().int().nonnegative(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

/**
 * What an identity card needs to reason about a state, as opposed to
 * merely naming it. The description says what the look actually is, the
 * origin episode says where it came from, and `hasImage` says whether
 * it is already produced — without those three an extraction cannot
 * tell that a modern-day episode needs a new state rather than a reuse
 * of a costume state it cannot see.
 */
export const StoryAssetVariantSummarySchema = StoryAssetVariantSchema
  .pick({
    id: true,
    inheritsFromVariantId: true,
    isDefault: true,
    refKey: true,
    stateKey: true,
    title: true,
  })
  .extend({
    description: z.string().trim().max(10_000).optional(),
    hasImage: z.boolean().default(false),
    originEpisodeId: id.optional(),
    productionContext: StoryAssetProductionContextSchema.optional(),
  })

export const StoryAssetImageSchema = z.object({
  id,
  storyAssetId: id,
  variantId: id,
  mediaObjectId: id,
  refKey: StoryAssetImageRefKeySchema,
  profile: StoryAssetImageProfileSchema.optional(),
  /** The picture is the person's own upload, not one rendered here (read from its file's origin). */
  supplied: z.boolean().optional(),
  isPrimary: z.boolean(),
  sortOrder: z.number().int().nonnegative(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const StoryAssetVoiceSchema = z.object({
  id,
  storyAssetId: id,
  mediaObjectId: id,
  refKey: StoryAssetVoiceRefKeySchema,
  note: z.string().trim().max(1_000).optional(),
  isPrimary: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

/**
 * The matching projection: identity names, aliases, a compactable
 * identity description, state labels, and stable refs. Image profiles
 * and media ids stay out so a whole scope remains cheap to rank while
 * extraction can still reconcile renamed identities and reuse states.
 */
export const StoryAssetSummarySchema = z.object({
  aliases: assetAliases,
  assetType: StoryAssetTypeSchema,
  description: z.string().trim().max(10_000).optional(),
  id: z.string().min(1),
  imageRefKeys: z.array(z.string().min(1)),
  name: z.string().min(1),
  refKey: z.string().min(1),
  variantRefKeys: z.array(StoryAssetVariantRefKeySchema),
  variantStateKeys: z.array(StoryAssetVariantStateKeySchema),
  variantSummaries: z.array(StoryAssetVariantSummarySchema),
  voiceRefKeys: z.array(z.string().min(1)),
})

export const StoryAssetSchema = z.object({
  /** Present on cover-only list rows. Open the asset to read all image versions. */
  imageCount: z.number().int().nonnegative().optional(),
  id,
  accountId: id,
  scope: AssetScopeSchema,
  assetType: StoryAssetTypeSchema,
  aliases: assetAliases,
  name: z.string().trim().min(1).max(160),
  refKey: StoryAssetRefKeySchema,
  description: z.string().trim().max(10_000).optional(),
  attributes,
  variants: z.array(StoryAssetVariantSchema).default([]),
  images: z.array(StoryAssetImageSchema).default([]),
  voices: z.array(StoryAssetVoiceSchema).default([]),
  productionRecipe: StoryAssetProductionRecipeSchema.optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const UpdateStoryAssetProductionRecipeRequestSchema = z.object({
  renderKey: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).max(120).optional(),
  recipe: StoryAssetProductionRecipeSchema,
  /** The state this recipe produces; omitted writes the asset-level seed. */
  variantId: id.optional(),
})

export const CreateStoryAssetRequestSchema = z.object({
  assetType: StoryAssetTypeSchema,
  aliases: assetAliases,
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(10_000).optional(),
  attributes,
  baseProductionContext: StoryAssetProductionContextSchema.optional(),
})

export const UpdateStoryAssetRequestSchema = z.object({
  aliases: assetAliases.optional(),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(10_000).nullable().optional(),
  attributes: attributes.optional(),
})

export const BindStoryAssetImageRequestSchema = z.object({
  mediaObjectId: id,
  variantId: id,
  isPrimary: z.boolean().optional(),
  profile: StoryAssetImageProfileSchema.optional(),
})

export const UpdateStoryAssetImageRequestSchema = z.object({
  /** Explicit human confirmation that this image satisfies the current state/view requirements. */
  confirmCurrentReference: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
  profile: StoryAssetImageProfileSchema.nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  variantId: id.optional(),
})

export const BindStoryAssetVoiceRequestSchema = z.object({
  mediaObjectId: id,
  isPrimary: z.boolean().optional(),
  note: z.string().trim().max(1_000).optional(),
})

const uploadOrdinal = z.number().int().positive().max(64)

/** A stable refKey for existing assets, or the exact name used by a
 * create_asset operation earlier in the same batch. */
const curationAssetRef = z.string().trim().min(1).max(160)

export const AssetCurationOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create_asset'),
    assetType: StoryAssetTypeSchema,
    aliases: assetAliases.optional(),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(10_000).optional(),
    attributes: attributes.optional(),
    baseProductionContext: StoryAssetProductionContextSchema.optional(),
  }),
  z.object({
    op: z.literal('bind_image'),
    assetRef: curationAssetRef,
    upload: uploadOrdinal,
    /** The state this picture shows; the asset's default state when omitted. */
    stateKey: z.string().trim().min(1).max(120).optional(),
    isPrimary: z.boolean().optional(),
  }),
  z.object({
    op: z.literal('bind_voice'),
    assetRef: curationAssetRef,
    upload: uploadOrdinal,
    isPrimary: z.boolean().optional(),
    note: z.string().trim().max(1_000).optional(),
  }),
  z.object({
    op: z.literal('update_description'),
    assetRef: curationAssetRef,
    description: z.string().trim().min(1).max(10_000),
  }),
  z.object({
    op: z.literal('create_variant'),
    assetRef: curationAssetRef,
    stateKey: StoryAssetVariantStateKeySchema,
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(10_000),
    productionContext: StoryAssetProductionContextSchema.optional(),
    inheritsFrom: z.string().trim().min(1).max(160).optional(),
  }),
  z.object({
    op: z.literal('update_variant'),
    variantRef: StoryAssetVariantRefKeySchema,
    description: z.string().trim().min(1).max(10_000).optional(),
    productionContext: StoryAssetProductionContextSchema.optional(),
  }),
  z.object({
    op: z.literal('link_identity'),
    existingRefKey: StoryAssetRefKeySchema,
    alias: assetAlias,
    reason: z.string().trim().min(1).max(1_000),
  }),
  z.object({
    op: z.literal('merge_asset'),
    sourceRefKey: StoryAssetRefKeySchema,
    targetRefKey: StoryAssetRefKeySchema,
    reason: z.string().trim().min(1).max(1_000),
  }),
  /** Takes an asset, with its states and images, out of the library (recoverable like a manual delete). */
  z.object({
    op: z.literal('delete_asset'),
    assetRef: curationAssetRef,
    reason: z.string().trim().min(1).max(1_000),
  }),
  /** Takes one non-default state, with its images, out of its asset. */
  z.object({
    op: z.literal('delete_variant'),
    variantRef: StoryAssetVariantRefKeySchema,
    reason: z.string().trim().min(1).max(1_000),
  }),
])

export const AssetCurationPlanSchema = z.object({
  operations: z.array(AssetCurationOperationSchema).min(1).max(50),
})

export const AssetOperationSummarySchema = z.object({
  op: z.string().trim().min(1).max(120),
  status: z.enum(['applied', 'rejected']),
  alias: assetAlias.optional(),
  assetRef: curationAssetRef.optional(),
  sourceRefKey: StoryAssetRefKeySchema.optional(),
  targetRefKey: StoryAssetRefKeySchema.optional(),
  variantRef: StoryAssetVariantRefKeySchema.optional(),
  mediaObjectId: id.optional(),
  reason: z.string().trim().max(1_000).optional(),
})

export const StoryAssetMergeIntentSchema = z.object({
  sourceRefKey: StoryAssetRefKeySchema,
  targetRefKey: StoryAssetRefKeySchema,
  reason: z.string().trim().min(1).max(1_000),
})

export const StoryAssetMergeProposalSchema = StoryAssetMergeIntentSchema.extend({
  sourceName: z.string().trim().min(1).max(160),
  targetName: z.string().trim().min(1).max(160),
})

/** Persistent asset destination; each execution freezes its own publication intent. */
export const ImageRequestSchema = z.object({
  operation: z.enum(['create', 'edit', 'regenerate']),
  resultPolicy: z.enum(['primary', 'additional', 'candidate']),
  /** The primary at approval time. null means there was none. */
  previousImage: z.string().min(1).optional().nullable(),
  sourceImage: z.string().min(1).optional(),
})
export type ImageRequest = z.infer<typeof ImageRequestSchema>

export const StoryAssetBindingSchema = z.object({
  request: ImageRequestSchema.optional(),
  storyAssetId: id,
  refKey: StoryAssetRefKeySchema,
  isPrimary: z.boolean().optional(),
  variantId: id,
  profile: StoryAssetImageProfileSchema.optional(),
  /**
   * The person asked for this image to replace the state's main image, even one they chose or
   * supplied themselves. Without it a person's choice is kept and the result waits as a candidate.
   */
  replacePrimary: z.boolean().optional(),
})

/** An image rendered for a state that waits for the person, because their own image was kept. */
export const StoryAssetImageCandidateSchema = z.object({
  id: z.string(), assetId: z.string(), variantId: z.string(), renderKey: z.string(), mediaObjectId: z.string(), createdAt: z.string(),
  /** Why it was not attached: the person's own choice was kept, or attaching it failed. */
  reason: z.enum(['manual_selection', 'sync_conflict', 'candidate', 'superseded', 'sync_failed']).optional(),
})
export type StoryAssetImageCandidate = z.infer<typeof StoryAssetImageCandidateSchema>
export const StoryAssetImageCandidatesResponseSchema = z.object({ items: z.array(StoryAssetImageCandidateSchema) })

export const CreateStoryAssetVariantRequestSchema = z.object({
  stateKey: StoryAssetVariantStateKeySchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(10_000).optional(),
  inheritsFromVariantId: id.optional(),
  productionContext: StoryAssetProductionContextSchema.optional(),
})

export const UpdateStoryAssetVariantRequestSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(10_000).nullable().optional(),
  inheritsFromVariantId: id.nullable().optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  productionContext: StoryAssetProductionContextSchema.nullable().optional(),
})

export const StoryAssetVariantParamsSchema = z.object({ id })

export const MergeStoryAssetsRequestSchema = z.object({
  sourceAssetId: id,
})

export const StoryAssetRefRewriteSchema = z.object({
  fromRefKey: z.string().min(1),
  toRefKey: z.string().min(1),
})

export const MergeStoryAssetsResponseSchema = z.object({
  item: StoryAssetSchema,
  refRewrites: z.array(StoryAssetRefRewriteSchema),
  sourceAssetId: id,
})

export const StoryAssetResponseSchema = z.object({
  item: StoryAssetSchema,
})

export const AssetScopeResponseSchema = z.object({
  scope: AssetScopeSchema,
})

export const StoryAssetListResponseSchema = z.object({
  items: z.array(StoryAssetSchema),
})

export const ProjectStoryAssetsParamsSchema = z.object({
  projectId: id,
})

export const WorkflowStoryAssetsParamsSchema = z.object({
  workflowId: id,
})

export const MoveWorkflowStoryAssetsRequestSchema = z.object({
  projectId: id,
})

export const MovedStoryAssetSchema = z.object({
  assetId: id,
  fromRefKey: StoryAssetRefKeySchema,
  toRefKey: StoryAssetRefKeySchema,
  refRewrites: z.array(z.object({ fromRefKey: z.string().min(1), toRefKey: z.string().min(1) })).optional(),
})

export const MoveWorkflowStoryAssetsResponseSchema = z.object({
  moved: z.array(MovedStoryAssetSchema),
})

export const StoryAssetParamsSchema = z.object({
  id,
})

export const StoryAssetImageParamsSchema = StoryAssetParamsSchema.extend({
  imageId: id,
})

export const StoryAssetVoiceParamsSchema = StoryAssetParamsSchema.extend({
  voiceId: id,
})

export const ListStoryAssetsQuerySchema = z.object({
  images: z.literal('covers').optional(),
  type: StoryAssetTypeSchema.optional(),
})

export const DeleteStoryAssetResponseSchema = z.object({
  success: z.literal(true),
})

export type AssetOperationSummary = z.infer<typeof AssetOperationSummarySchema>
export type AssetScope = z.infer<typeof AssetScopeSchema>
export type AssetScopeType = z.infer<typeof AssetScopeTypeSchema>
export type AssetScopeResponse = z.infer<typeof AssetScopeResponseSchema>
export type MovedStoryAsset = z.infer<typeof MovedStoryAssetSchema>
export type MergeStoryAssetsRequest = z.infer<typeof MergeStoryAssetsRequestSchema>
export type MergeStoryAssetsResponse = z.infer<typeof MergeStoryAssetsResponseSchema>
export type MoveWorkflowStoryAssetsRequest = z.infer<typeof MoveWorkflowStoryAssetsRequestSchema>
export type MoveWorkflowStoryAssetsResponse = z.infer<typeof MoveWorkflowStoryAssetsResponseSchema>
export type WorkflowStoryAssetsParams = z.infer<typeof WorkflowStoryAssetsParamsSchema>
export type BindStoryAssetImageRequest = z.infer<typeof BindStoryAssetImageRequestSchema>
export type BindStoryAssetVoiceRequest = z.infer<typeof BindStoryAssetVoiceRequestSchema>
export type CreateStoryAssetRequest = z.infer<typeof CreateStoryAssetRequestSchema>
export type DeleteStoryAssetResponse = z.infer<typeof DeleteStoryAssetResponseSchema>
export type ListStoryAssetsQuery = z.infer<typeof ListStoryAssetsQuerySchema>
export type ProjectStoryAssetsParams = z.infer<typeof ProjectStoryAssetsParamsSchema>
export type StoryAsset = z.infer<typeof StoryAssetSchema>
export type StoryAssetVariant = z.infer<typeof StoryAssetVariantSchema>
export type ScenePopulation = z.infer<typeof ScenePopulationSchema>
export type AssetRequirementEvidence = z.infer<typeof AssetRequirementEvidenceSchema>
export type AssetReferenceRequirement = z.infer<typeof AssetReferenceRequirementSchema>
export type StoryAssetProductionContext = z.infer<typeof StoryAssetProductionContextSchema>
export type StoryAssetVariantSummary = z.infer<typeof StoryAssetVariantSummarySchema>
export type StoryAssetRefRewrite = z.infer<typeof StoryAssetRefRewriteSchema>
export type StoryAssetVariantRefKey = z.infer<typeof StoryAssetVariantRefKeySchema>
export type StoryAssetVariantStateKey = z.infer<typeof StoryAssetVariantStateKeySchema>
export type StoryAssetBinding = z.infer<typeof StoryAssetBindingSchema>
export type StoryAssetProductionRecipe = z.infer<typeof StoryAssetProductionRecipeSchema>
export type UpdateStoryAssetProductionRecipeRequest = z.infer<typeof UpdateStoryAssetProductionRecipeRequestSchema>
export type StoryAssetImage = z.infer<typeof StoryAssetImageSchema>
export type StoryAssetMergeIntent = z.infer<typeof StoryAssetMergeIntentSchema>
export type StoryAssetMergeProposal = z.infer<typeof StoryAssetMergeProposalSchema>
export type StoryAssetImageProfile = z.infer<typeof StoryAssetImageProfileSchema>
export type StoryAssetImageParams = z.infer<typeof StoryAssetImageParamsSchema>
export type AssetCurationOperation = z.infer<typeof AssetCurationOperationSchema>
export type AssetCurationPlan = z.infer<typeof AssetCurationPlanSchema>
export type StoryAssetListResponse = z.infer<typeof StoryAssetListResponseSchema>
export type StoryAssetParams = z.infer<typeof StoryAssetParamsSchema>
export type StoryAssetResponse = z.infer<typeof StoryAssetResponseSchema>
export type StoryAssetType = z.infer<typeof StoryAssetTypeSchema>
export type StoryAssetVoice = z.infer<typeof StoryAssetVoiceSchema>
export type StoryAssetVoiceParams = z.infer<typeof StoryAssetVoiceParamsSchema>
export type UpdateStoryAssetImageRequest = z.infer<typeof UpdateStoryAssetImageRequestSchema>
export type UpdateStoryAssetRequest = z.infer<typeof UpdateStoryAssetRequestSchema>
export type CreateStoryAssetVariantRequest = z.infer<typeof CreateStoryAssetVariantRequestSchema>
export type UpdateStoryAssetVariantRequest = z.infer<typeof UpdateStoryAssetVariantRequestSchema>
export type StoryAssetSummary = z.infer<typeof StoryAssetSummarySchema>

export { assetReferencePopulation, assetVariantPopulation, assetStyleRevision, assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, imageMatchesAssetReference, assetImageSuppliedByPerson, assetReferenceCoverage, assetImageIsCurrent, assetStateDefaultImage, assetStateSuggestedReferences, assetImageOutdatedReasons, assetStateBinding, assetStateBindingChanged, type AssetImageOutdatedReason, type AssetStateBinding } from './asset-production'
