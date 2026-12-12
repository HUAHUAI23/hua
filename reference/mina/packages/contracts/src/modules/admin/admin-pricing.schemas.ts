import { z } from 'zod'

import { PricingRuleSchema, PricingSubjectKindSchema } from '../pricing/pricing.schemas'
import { BillingMetricSchema, IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * Where a rule sits relative to now. It is derived from `activeFrom`/`activeTo`
 * rather than stored, because pricing already reads the window on every
 * estimate — a second, stored copy of "is this live" would be the thing that
 * drifts.
 */
export const PricingRuleStateSchema = z.enum(['active', 'scheduled', 'expired'])

export const AdminPricingRuleSchema = PricingRuleSchema.extend({
  /** The catalogue's name for the model, when the platform implements one. */
  displayName: z.string().min(1).optional(),
  /**
   * False when no provider adapter (or platform model option) carries this
   * model id. A price on an unknown model is legal but never sells anything,
   * so the console says so instead of quietly listing it as covered.
   */
  registered: z.boolean(),
  state: PricingRuleStateSchema,
  updatedAt: IsoDateTimeSchema,
})

export const AdminPricingRuleSortSchema = z.enum([
  'model_asc',
  'price_desc',
  'price_asc',
  'updated_desc',
])

export const AdminPricingRuleListQuerySchema = z.object({
  billingMetric: BillingMetricSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  provider: z.string().trim().min(1).max(120).optional(),
  /** Matches model id, provider, tier key or rule id. */
  search: z.string().trim().min(1).max(200).optional(),
  sort: AdminPricingRuleSortSchema.default('model_asc'),
  state: PricingRuleStateSchema.optional(),
  taskKind: PricingSubjectKindSchema.optional(),
})

/**
 * Coverage, not volume: the number an operator acts on is how many sellable
 * models still have no live price, because those are the ones the product hides
 * from every model picker.
 */
export const AdminPricingSummarySchema = z.object({
  activeRuleCount: z.number().int().nonnegative(),
  modelCount: z.number().int().nonnegative(),
  pricedModelCount: z.number().int().nonnegative(),
  ruleCount: z.number().int().nonnegative(),
  unpricedModelCount: z.number().int().nonnegative(),
})

export const AdminPricingRuleListResponseSchema = z.object({
  items: z.array(AdminPricingRuleSchema),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  summary: AdminPricingSummarySchema,
  totalCount: z.number().int().nonnegative(),
})

export const AdminPricingRuleResponseSchema = z.object({ item: AdminPricingRuleSchema })
export const AdminPricingRuleParamsSchema = z.object({ ruleId: z.string().min(1).max(200) })

/**
 * One priceable model, as the console offers it in the rule form and lists it
 * on the coverage tab. `pricingKeys` are the tiers this model actually charges
 * by — resolutions for video, sizes for images — so a tier is picked from the
 * model's own vocabulary instead of typed from memory.
 */
export const AdminPricingModelSchema = z.object({
  activeRuleCount: z.number().int().nonnegative(),
  billingMetric: BillingMetricSchema,
  displayName: z.string().min(1),
  maxUnitPrice: z.number().nonnegative().optional(),
  minUnitPrice: z.number().nonnegative().optional(),
  model: z.string().min(1),
  pricingKeys: z.array(z.string().min(1)),
  provider: z.string().min(1),
  taskKind: PricingSubjectKindSchema,
})

export const AdminPricingCatalogResponseSchema = z.object({
  items: z.array(AdminPricingModelSchema),
})

const unitPrice = z.number().nonnegative().max(1_000_000)
const pricingKey = z.string().trim().min(1).max(120)
const currency = z.string().trim().min(1).max(16).default('credit')

const pricingWindow = {
  /** Omitted means the rule starts the moment it is saved. */
  activeFrom: IsoDateTimeSchema.optional(),
  /** Omitted means the rule has no end. */
  activeTo: IsoDateTimeSchema.optional(),
}

const assertOrderedWindow = (
  value: { activeFrom?: string | undefined; activeTo?: string | undefined },
  ctx: z.RefinementCtx,
): void => {
  if (value.activeFrom && value.activeTo && Date.parse(value.activeTo) <= Date.parse(value.activeFrom)) {
    ctx.addIssue({
      code: 'custom',
      message: 'The end of the window must come after its start.',
      path: ['activeTo'],
    })
  }
}

export const CreateAdminPricingRuleSchema = z
  .object({
    ...pricingWindow,
    billingMetric: BillingMetricSchema,
    currency,
    model: z.string().trim().min(1).max(300),
    /** Absent prices every tier of the model; set, it prices one. */
    pricingKey: pricingKey.optional(),
    /** Higher wins when two rules match the same request. */
    priority: z.number().int().min(0).max(1000).default(10),
    provider: z.string().trim().min(1).max(120),
    taskKind: PricingSubjectKindSchema,
    unitPrice,
  })
  .superRefine(assertOrderedWindow)

/**
 * Editing keeps a rule's identity — task kind, provider, model, tier and metric
 * are what pricing matches on, so changing them would silently re-target the
 * rule rather than re-price it. Those are a delete and a create.
 */
export const UpdateAdminPricingRuleSchema = z
  .object({
    ...pricingWindow,
    currency,
    priority: z.number().int().min(0).max(1000),
    unitPrice,
  })
  .superRefine(assertOrderedWindow)

export type AdminPricingCatalogResponse = z.infer<typeof AdminPricingCatalogResponseSchema>
export type AdminPricingModel = z.infer<typeof AdminPricingModelSchema>
export type AdminPricingRule = z.infer<typeof AdminPricingRuleSchema>
export type AdminPricingRuleListQuery = z.infer<typeof AdminPricingRuleListQuerySchema>
export type AdminPricingRuleListResponse = z.infer<typeof AdminPricingRuleListResponseSchema>
export type AdminPricingRuleResponse = z.infer<typeof AdminPricingRuleResponseSchema>
export type AdminPricingRuleSort = z.infer<typeof AdminPricingRuleSortSchema>
export type AdminPricingSummary = z.infer<typeof AdminPricingSummarySchema>
export type CreateAdminPricingRuleInput = z.infer<typeof CreateAdminPricingRuleSchema>
export type PricingRuleState = z.infer<typeof PricingRuleStateSchema>
export type UpdateAdminPricingRuleInput = z.infer<typeof UpdateAdminPricingRuleSchema>
