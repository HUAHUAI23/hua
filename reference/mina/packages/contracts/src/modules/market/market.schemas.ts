/**
 * The creative market (docs/design/creative-market): accounts sell prompt packages of the
 * screenwriting and studio workbenches for platform credits. A buyer gets a licence to use a
 * package, never a copy of it.
 */
import { z } from 'zod'

import { ChainKeySchema } from '../agent/chain.schemas'
import { PlaybookStageSchema, ScriptPlaybookModuleSchema } from '../screenwriting/playbook.schemas'

export * from './prompt-source'
export * from './shell.schemas'

const IsoDateTime = z.string().datetime({ offset: true })
const Id = z.string().min(1).max(200)

export const MARKET_LIMITS = {
  title: 60,
  summary: 160,
  description: 20_000,
  tags: 5,
  examples: 3,
  exampleInput: 2_000,
  exampleOutput: 4_000,
  changelog: 500,
  review: 500,
  reply: 500,
  reportDetails: 2_000,
  reason: 500,
  featuredNote: 80,
  /** The unit conversion keeps the former 100,000-credit range's yuan value. */
  priceMax: 1_000_000,
  priceSteps: 12,
  trialScope: 20,
} as const

export const MarketKindSchema = z.enum(['script', 'studio'])
export const MarketLocaleSchema = z.enum(['zh-Hans', 'en'])
export const MarketListingStatusSchema = z.enum(['draft', 'pending', 'published', 'delisted', 'suspended', 'removed'])
export const MarketVisibilitySchema = z.enum(['public', 'hidden'])
export const MarketVersionStatusSchema = z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'superseded'])
export const MarketPurchaseStatusSchema = z.enum(['active', 'revoked'])
export const MarketSettlementStatusSchema = z.enum(['free', 'pending', 'settled', 'cancelled'])
export const MarketSortSchema = z.enum(['popular', 'latest', 'rating'])
export const MarketPriceFilterSchema = z.enum(['free', 'paid'])
export const MarketListingEligibilitySchema = z.enum(['all', 'members'])
export const MarketTagScopeSchema = z.enum(['script', 'studio', 'both'])
export const MarketReportTargetSchema = z.enum(['listing', 'review'])
export const MarketListingReportReasonSchema = z.enum(['plagiarism', 'prohibited', 'misleading', 'malicious', 'other'])
export const MarketReviewReportReasonSchema = z.enum(['abuse', 'spam', 'irrelevant', 'other'])
export const MarketReportReasonSchema = z.enum(['plagiarism', 'prohibited', 'misleading', 'malicious', 'abuse', 'spam', 'irrelevant', 'other'])
export const MarketReportStatusSchema = z.enum(['open', 'dismissed', 'actioned'])
export const MarketReportActionSchema = z.enum(['suspend', 'remove', 'hide_review'])
export const MarketRiskFlagSchema = z.enum(['same_ip', 'invite_relation'])


// Policy

export const MarketPolicySchema = z.object({
  enabled: z.boolean(),
  listingEligibility: MarketListingEligibilitySchema,
  priceMin: z.number().int().min(0).max(MARKET_LIMITS.priceMax),
  priceMax: z.number().int().min(0).max(MARKET_LIMITS.priceMax),
  /** The prices a seller picks from; a price between them is a custom price inside the range. */
  priceSteps: z.array(z.number().int().min(0).max(MARKET_LIMITS.priceMax)).max(MARKET_LIMITS.priceSteps),
  /** Platform commission in basis points (2000 = 20 %). */
  commissionBps: z.number().int().min(0).max(9_000),
  /** Days a sale's income waits before it reaches the seller's balance. */
  settlementDays: z.number().int().min(0).max(90),
  /** Trial turns per account and listing. 0 turns trials off. */
  trialTurnLimit: z.number().int().min(0).max(100),
  /** Days a trial script or conversation is kept. */
  trialRetentionDays: z.number().int().min(1).max(90),
}).superRefine((policy, context) => {
  if (policy.priceMin > policy.priceMax) context.addIssue({ code: 'custom', path: ['priceMax'], message: 'The highest price must not be below the lowest.' })
  policy.priceSteps.forEach((step, index) => {
    if (step < policy.priceMin || step > policy.priceMax) context.addIssue({ code: 'custom', path: ['priceSteps', index], message: 'Every price step must be inside the price range.' })
  })
})

export const MarketPolicyViewSchema = z.object({
  config: MarketPolicySchema,
  defaults: MarketPolicySchema,
  source: z.enum(['database', 'default']),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTime.optional(),
})
export const SaveMarketPolicySchema = z.object({ config: MarketPolicySchema, expectedRevision: z.number().int().nonnegative() })

/** What every signed-in page needs to know about the market. */
export const MarketAccessSchema = z.object({
  enabled: z.boolean(),
  canSell: z.boolean(),
  listingEligibility: MarketListingEligibilitySchema,
  priceMin: z.number().int(),
  priceMax: z.number().int(),
  priceSteps: z.array(z.number().int()),
  commissionBps: z.number().int(),
  settlementDays: z.number().int(),
  trialTurnLimit: z.number().int(),
})

// Tags

export const MarketTagSchema = z.object({
  id: Id,
  slug: z.string().min(1).max(80),
  nameZhHans: z.string().min(1).max(40),
  nameEn: z.string().min(1).max(40),
  scope: MarketTagScopeSchema,
  sortOrder: z.number().int(),
  enabled: z.boolean(),
})
export const SaveMarketTagSchema = z.object({
  nameZhHans: z.string().trim().min(1).max(40),
  nameEn: z.string().trim().min(1).max(40),
  scope: MarketTagScopeSchema.default('both'),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  enabled: z.boolean().default(true),
})
export const MarketPublicTagSchema = z.object({ id: Id, label: z.string().min(1), scope: MarketTagScopeSchema })

// Listing input

export const MarketCoverTemplateSchema = z.object({
  templateId: z.string().min(1).max(40),
  paletteId: z.string().min(1).max(40),
  theme: z.string().max(40),
})
export const MarketCoverSchema = z.object({
  cardMediaId: Id,
  heroMediaId: Id,
  /** Kept so the cover editor can reopen a template cover where it was left. */
  template: MarketCoverTemplateSchema.optional(),
})
export const MarketTrialScopeSchema = z.object({
  stages: z.array(z.number().int().min(1).max(100)).max(MARKET_LIMITS.trialScope).optional(),
  chains: z.array(ChainKeySchema).max(MARKET_LIMITS.trialScope).optional(),
})
export const MarketExampleSchema = z.object({
  input: z.string().trim().min(1).max(MARKET_LIMITS.exampleInput),
  output: z.string().trim().min(1).max(MARKET_LIMITS.exampleOutput),
})

/** The listing form as the seller left it. Every field is optional until submission. */
export const MarketDraftSchema = z.object({
  sourcePackageId: Id.optional(),
  title: z.string().max(MARKET_LIMITS.title).optional(),
  summary: z.string().max(MARKET_LIMITS.summary).optional(),
  description: z.string().max(MARKET_LIMITS.description).optional(),
  tagIds: z.array(Id).max(MARKET_LIMITS.tags).optional(),
  cover: MarketCoverSchema.optional(),
  trialScope: MarketTrialScopeSchema.optional(),
  examples: z.array(MarketExampleSchema).max(MARKET_LIMITS.examples).optional(),
  changelog: z.string().max(MARKET_LIMITS.changelog).optional(),
  price: z.number().int().min(0).max(MARKET_LIMITS.priceMax).optional(),
  visibility: MarketVisibilitySchema.optional(),
})
export const CreateMarketListingSchema = z.object({ kind: MarketKindSchema, draft: MarketDraftSchema.default({}) })
export const SaveMarketDraftSchema = z.object({ draft: MarketDraftSchema })
export const SubmitMarketListingSchema = z.object({
  /** The seller states the package is their own work. */
  originalDeclared: z.literal(true),
})
export const UpdateMarketPriceSchema = z.object({ price: z.number().int().min(0).max(MARKET_LIMITS.priceMax) })
export const UpdateMarketVisibilitySchema = z.object({ visibility: MarketVisibilitySchema })

// Content

export const MarketStudioModuleSchema = z.object({ name: z.string(), content: z.string(), isEnabled: z.boolean() })
export const MarketStudioContentSchema = z.object({
  chains: z.record(z.string(), z.array(MarketStudioModuleSchema)),
})
export const MarketScriptContentSchema = z.object({
  stageOrder: z.array(z.number().int()),
  stages: z.array(PlaybookStageSchema),
  modules: z.array(ScriptPlaybookModuleSchema),
})
export const MarketContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('studio'), locale: MarketLocaleSchema, studio: MarketStudioContentSchema }),
  z.object({ kind: z.literal('script'), locale: MarketLocaleSchema, script: MarketScriptContentSchema }),
])
export const MarketCoverageSchema = z.object({
  stages: z.array(z.object({ stage: z.number().int(), title: z.string() })).optional(),
  chains: z.array(z.string()).optional(),
})

/** A package of the seller's own that can be listed. */
export const MarketSourcePackageSchema = z.object({
  id: Id,
  kind: MarketKindSchema,
  name: z.string(),
  description: z.string(),
  locale: MarketLocaleSchema,
  moduleCount: z.number().int().nonnegative(),
  updatedAt: IsoDateTime,
  /** The listing a public package was copied from; shown to reviewers, never a block. */
  originListingId: Id.optional(),
  coverage: MarketCoverageSchema,
})

// Views

export const MarketCoverUrlsSchema = z.object({ card: z.string().min(1), hero: z.string().min(1) })
export const MarketSellerSchema = z.object({ accountId: Id, name: z.string().min(1) })

export const MarketListingCardSchema = z.object({
  id: Id,
  kind: MarketKindSchema,
  locale: MarketLocaleSchema,
  title: z.string(),
  summary: z.string(),
  cover: MarketCoverUrlsSchema.nullable(),
  tags: z.array(MarketPublicTagSchema),
  price: z.number().int().nonnegative(),
  visibility: MarketVisibilitySchema,
  seller: MarketSellerSchema,
  ratingAvg: z.number().nonnegative(),
  ratingCount: z.number().int().nonnegative(),
  salesCount: z.number().int().nonnegative(),
  featured: z.boolean(),
  featuredNote: z.string().optional(),
  owned: z.boolean(),
  lastVersionAt: IsoDateTime.nullable(),
})

export const MarketVersionSummarySchema = z.object({
  id: Id,
  versionNo: z.number().int().positive(),
  status: MarketVersionStatusSchema,
  changelog: z.string(),
  submittedAt: IsoDateTime,
  reviewedAt: IsoDateTime.optional(),
  rejectReason: z.string().optional(),
})

export const MarketReviewSchema = z.object({
  id: Id,
  rating: z.number().int().min(1).max(5),
  body: z.string(),
  author: z.object({ name: z.string() }),
  sellerReply: z.string().optional(),
  sellerRepliedAt: IsoDateTime.optional(),
  editedAt: IsoDateTime.optional(),
  createdAt: IsoDateTime,
  mine: z.boolean(),
  status: z.enum(['visible', 'hidden']),
})

export const MarketListingDetailSchema = MarketListingCardSchema.extend({
  status: MarketListingStatusSchema,
  description: z.string(),
  examples: z.array(MarketExampleSchema),
  coverage: MarketCoverageSchema,
  trialScope: MarketTrialScopeSchema,
  version: MarketVersionSummarySchema.nullable(),
  versions: z.array(MarketVersionSummarySchema),
  firstPublishedAt: IsoDateTime.nullable(),
  ratingDistribution: z.array(z.number().int().nonnegative()).length(5),
  isSeller: z.boolean(),
  purchase: z.object({ id: Id, status: MarketPurchaseStatusSchema, shellPackageId: Id.optional() }).optional(),
  canReview: z.boolean(),
  myReview: MarketReviewSchema.optional(),
  /** Content can be read (public and owned, or the seller's own). */
  canViewContent: z.boolean(),
  trial: z.object({ available: z.boolean(), turnsUsed: z.number().int().nonnegative(), turnLimit: z.number().int().nonnegative() }),
  /** Using and trying run models, so they go through the membership gate when it is on. */
  membershipRequired: z.boolean(),
})

export const MarketListQuerySchema = z.object({
  kind: MarketKindSchema.default('script'),
  sort: MarketSortSchema.default('popular'),
  tagIds: z.string().max(400).optional().transform(value => value ? value.split(',').filter(Boolean).slice(0, MARKET_LIMITS.tags) : undefined),
  price: MarketPriceFilterSchema.optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(48).default(24),
})
export const MarketListResponseSchema = z.object({ items: z.array(MarketListingCardSchema), nextCursor: z.string().optional() })
export const MarketFeaturedResponseSchema = z.object({ items: z.array(MarketListingCardSchema) })
export const MarketListingDetailResponseSchema = z.object({ item: MarketListingDetailSchema })
export const MarketContentResponseSchema = z.object({ item: MarketContentSchema })
export const MarketTagsResponseSchema = z.object({ items: z.array(MarketPublicTagSchema) })

// Purchases

export const PurchaseMarketListingSchema = z.object({ expectedPrice: z.number().int().min(0).max(MARKET_LIMITS.priceMax) })
export const MarketPurchaseSchema = z.object({
  id: Id,
  orderNo: z.string(),
  listing: z.object({
    id: Id, kind: MarketKindSchema, locale: MarketLocaleSchema, title: z.string(),
    visibility: MarketVisibilitySchema, status: MarketListingStatusSchema, cover: MarketCoverUrlsSchema.nullable(),
  }),
  price: z.number().nonnegative(),
  status: MarketPurchaseStatusSchema,
  settlementStatus: MarketSettlementStatusSchema,
  refundAmount: z.number().nonnegative(),
  shellPackageId: Id.optional(),
  /** The shell was removed from the package list; adding it back restores it. */
  shellRemoved: z.boolean(),
  createdAt: IsoDateTime,
})
export const MarketPurchaseResponseSchema = z.object({ item: MarketPurchaseSchema })
export const MarketPurchaseListQuerySchema = z.object({
  kind: MarketKindSchema.optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
export const MarketPurchaseListResponseSchema = z.object({ items: z.array(MarketPurchaseSchema), nextCursor: z.string().optional() })
export const ForkMarketPurchaseSchema = z.object({ name: z.string().trim().min(1).max(120) })
export const ForkMarketPurchaseResponseSchema = z.object({ packageId: Id, kind: MarketKindSchema })

// Seller

export const MarketSellerListingSchema = z.object({
  id: Id,
  kind: MarketKindSchema,
  locale: MarketLocaleSchema.nullable(),
  title: z.string(),
  status: MarketListingStatusSchema,
  visibility: MarketVisibilitySchema,
  price: z.number().int().nonnegative(),
  cover: MarketCoverUrlsSchema.nullable(),
  versionNo: z.number().int().nonnegative(),
  pendingVersion: MarketVersionSummarySchema.optional(),
  lastRejected: MarketVersionSummarySchema.optional(),
  hasDraft: z.boolean(),
  canDelete: z.boolean().default(false),
  archivedAt: IsoDateTime.nullable().default(null),
  salesCount: z.number().int().nonnegative(),
  ratingAvg: z.number().nonnegative(),
  ratingCount: z.number().int().nonnegative(),
  updatedAt: IsoDateTime,
})
export const MarketSellerListingDetailSchema = MarketSellerListingSchema.extend({
  draft: MarketDraftSchema,
  versions: z.array(MarketVersionSummarySchema),
  firstPublishedAt: IsoDateTime.nullable(),
})
export const MarketSellerOverviewSchema = z.object({
  pendingIncome: z.number().nonnegative(),
  settledIncome: z.number().nonnegative(),
  orders: z.number().int().nonnegative(),
  listings: z.number().int().nonnegative(),
})
export const MarketSellerOrderSchema = z.object({
  id: Id,
  orderNo: z.string(),
  listing: z.object({ id: Id, title: z.string() }),
  price: z.number().nonnegative(),
  commissionAmount: z.number().nonnegative(),
  sellerAmount: z.number().nonnegative(),
  settlementStatus: MarketSettlementStatusSchema,
  settleAt: IsoDateTime.optional(),
  status: MarketPurchaseStatusSchema,
  createdAt: IsoDateTime,
})
export const MarketSellerListingsResponseSchema = z.object({ items: z.array(MarketSellerListingSchema), nextCursor: z.string().optional(), overview: MarketSellerOverviewSchema })
export const MarketSellerListingResponseSchema = z.object({ item: MarketSellerListingDetailSchema })
export const MarketSellerOrdersResponseSchema = z.object({ items: z.array(MarketSellerOrderSchema), nextCursor: z.string().optional() })
export const MarketSourcesResponseSchema = z.object({ items: z.array(MarketSourcePackageSchema) })
export const MarketSourcesQuerySchema = z.object({ kind: MarketKindSchema })
export const MarketCursorQuerySchema = z.object({
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
export const MarketSellerListQuerySchema = MarketCursorQuerySchema.extend({
  archived: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
})

// Trials

export const MarketTrialSchema = z.object({
  kind: MarketKindSchema,
  /** The hidden trial script (screenwriting) or trial conversation (studio). */
  scriptId: Id.optional(),
  threadId: Id.optional(),
  turnsUsed: z.number().int().nonnegative(),
  turnLimit: z.number().int().nonnegative(),
  scope: MarketTrialScopeSchema,
  expiresAt: IsoDateTime,
})
export const MarketTrialResponseSchema = z.object({ item: MarketTrialSchema })

// Reviews and reports

export const UpsertMarketReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(MARKET_LIMITS.review).default(''),
})
export const ReplyMarketReviewSchema = z.object({ body: z.string().trim().min(1).max(MARKET_LIMITS.reply) })
export const MarketReviewListResponseSchema = z.object({ items: z.array(MarketReviewSchema), nextCursor: z.string().optional() })
export const MarketReviewResponseSchema = z.object({ item: MarketReviewSchema })

export const CreateMarketReportSchema = z.object({
  targetType: MarketReportTargetSchema,
  targetId: Id,
  reason: MarketReportReasonSchema,
  details: z.string().trim().max(MARKET_LIMITS.reportDetails).default(''),
  evidenceListingId: Id.optional(),
}).superRefine((report, context) => {
  const allowed = report.targetType === 'listing' ? MarketListingReportReasonSchema.options : MarketReviewReportReasonSchema.options
  if (!(allowed as readonly string[]).includes(report.reason)) context.addIssue({ code: 'custom', path: ['reason'], message: 'This reason does not apply to the reported item.' })
})
export const MarketReportSchema = z.object({
  id: Id,
  targetType: MarketReportTargetSchema,
  targetId: Id,
  listing: z.object({ id: Id, title: z.string() }),
  reason: MarketReportReasonSchema,
  details: z.string(),
  status: MarketReportStatusSchema,
  action: MarketReportActionSchema.optional(),
  resolution: z.string().optional(),
  createdAt: IsoDateTime,
  handledAt: IsoDateTime.optional(),
})
export const MarketReportResponseSchema = z.object({ item: MarketReportSchema })
export const MarketReportListResponseSchema = z.object({ items: z.array(MarketReportSchema), nextCursor: z.string().optional() })

// Administration

export const AdminMarketAccountSchema = z.object({ accountId: Id, name: z.string() })
export const AdminMarketReviewQueueItemSchema = z.object({
  versionId: Id,
  listingId: Id,
  kind: MarketKindSchema,
  locale: MarketLocaleSchema,
  title: z.string(),
  cover: MarketCoverUrlsSchema.nullable().default(null),
  seller: AdminMarketAccountSchema,
  versionNo: z.number().int().positive(),
  submittedAt: IsoDateTime,
  originListingId: Id.optional(),
})
export const AdminMarketVersionDetailSchema = z.object({
  version: MarketVersionSummarySchema.extend({
    title: z.string(), summary: z.string(), description: z.string(), tags: z.array(MarketPublicTagSchema),
    cover: MarketCoverUrlsSchema.nullable(), trialScope: MarketTrialScopeSchema, examples: z.array(MarketExampleSchema),
  }),
  listing: z.object({
    id: Id, kind: MarketKindSchema, locale: MarketLocaleSchema, status: MarketListingStatusSchema, visibility: MarketVisibilitySchema,
    price: z.number().int(), seller: AdminMarketAccountSchema, firstPublishedAt: IsoDateTime.nullable(),
  }),
  content: MarketContentSchema,
  previousContent: MarketContentSchema.optional(),
  coverage: MarketCoverageSchema,
  origin: z.object({ listingId: Id, title: z.string(), firstPublishedAt: IsoDateTime.nullable() }).optional(),
  sellerListings: z.array(z.object({ id: Id, title: z.string(), status: MarketListingStatusSchema })),
})
export const AdminMarketListingSchema = z.object({
  id: Id,
  kind: MarketKindSchema,
  locale: MarketLocaleSchema.nullable(),
  title: z.string(),
  seller: AdminMarketAccountSchema,
  status: MarketListingStatusSchema,
  visibility: MarketVisibilitySchema,
  price: z.number().int(),
  featuredRank: z.number().int().nullable(),
  featuredNote: z.string().optional(),
  salesCount: z.number().int(),
  ratingAvg: z.number(),
  ratingCount: z.number().int(),
  cover: MarketCoverUrlsSchema.nullable(),
  firstPublishedAt: IsoDateTime.nullable(),
  updatedAt: IsoDateTime,
})
export const AdminMarketListingQuerySchema = z.object({
  status: MarketListingStatusSchema.optional(),
  kind: MarketKindSchema.optional(),
  tagId: Id.optional(),
  sellerAccountId: Id.optional(),
  featured: z.enum(['true', 'false']).optional().transform(value => value === undefined ? undefined : value === 'true'),
  q: z.string().trim().min(1).max(64).optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})
export const AdminMarketListingActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('feature'), featuredRank: z.number().int().min(1).max(1_000), featuredNote: z.string().trim().max(MARKET_LIMITS.featuredNote).default('') }),
  z.object({ action: z.literal('unfeature') }),
  z.object({ action: z.literal('suspend'), reason: z.string().trim().min(1).max(MARKET_LIMITS.reason) }),
  z.object({ action: z.literal('restore'), reason: z.string().trim().max(MARKET_LIMITS.reason).default('') }),
  z.object({ action: z.literal('remove'), reason: z.string().trim().min(1).max(MARKET_LIMITS.reason), revokeLicenses: z.boolean(), refund: z.boolean() }),
])
export const AdminMarketReviewDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve') }),
  z.object({ decision: z.literal('reject'), reason: z.string().trim().min(1).max(MARKET_LIMITS.reason) }),
])
export const AdminMarketOrderSchema = z.object({
  id: Id,
  orderNo: z.string(),
  listing: z.object({ id: Id, title: z.string() }),
  buyer: AdminMarketAccountSchema,
  seller: AdminMarketAccountSchema,
  price: z.number(),
  commissionAmount: z.number(),
  sellerAmount: z.number(),
  status: MarketPurchaseStatusSchema,
  settlementStatus: MarketSettlementStatusSchema,
  settleAt: IsoDateTime.optional(),
  refundAmount: z.number(),
  clawbackAmount: z.number(),
  platformAbsorbed: z.number(),
  riskFlags: z.array(MarketRiskFlagSchema),
  createdAt: IsoDateTime,
})
export const AdminMarketOrderQuerySchema = z.object({
  listingId: Id.optional(),
  settlementStatus: MarketSettlementStatusSchema.optional(),
  risky: z.enum(['true', 'false']).optional().transform(value => value === undefined ? undefined : value === 'true'),
  q: z.string().trim().min(1).max(64).optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})
export const AdminMarketRefundSchema = z.object({ reason: z.string().trim().min(1).max(MARKET_LIMITS.reason), revoke: z.boolean().default(true) })
export const AdminMarketReportSchema = MarketReportSchema.extend({
  reporter: AdminMarketAccountSchema,
  review: MarketReviewSchema.optional(),
  /** Both sides of a plagiarism report, for the time evidence. */
  timeline: z.array(z.object({
    listingId: Id, title: z.string(), seller: AdminMarketAccountSchema, firstPublishedAt: IsoDateTime.nullable(),
    versions: z.array(z.object({ versionNo: z.number().int(), status: MarketVersionStatusSchema, submittedAt: IsoDateTime, reviewedAt: IsoDateTime.optional() })),
  })),
})
export const AdminMarketReportQuerySchema = z.object({
  status: MarketReportStatusSchema.optional(),
  targetType: MarketReportTargetSchema.optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})
export const ResolveMarketReportSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('dismiss'), resolution: z.string().trim().min(1).max(MARKET_LIMITS.reason) }),
  z.object({ action: z.literal('suspend'), resolution: z.string().trim().min(1).max(MARKET_LIMITS.reason) }),
  z.object({ action: z.literal('remove'), resolution: z.string().trim().min(1).max(MARKET_LIMITS.reason), revokeLicenses: z.boolean(), refund: z.boolean() }),
  z.object({ action: z.literal('hide_review'), resolution: z.string().trim().min(1).max(MARKET_LIMITS.reason) }),
])

export const MarketAnalyticsQuerySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
}).refine(query => query.from <= query.to, { message: 'Choose an ordered date range.', path: ['to'] })
export const MarketAnalyticsSchema = z.object({
  summary: z.object({
    gross: z.number(), commission: z.number(), sellerIncome: z.number(), refunds: z.number(),
    orders: z.number().int(), freeClaims: z.number().int(), buyers: z.number().int(),
    trialAccounts: z.number().int(), conversion: z.number().nullable(),
  }),
  trend: z.array(z.object({ day: z.iso.date(), gross: z.number(), commission: z.number(), orders: z.number().int() })),
  topListings: z.array(z.object({ id: Id, title: z.string(), orders: z.number().int(), gross: z.number() })),
  topSellers: z.array(z.object({ accountId: Id, name: z.string(), orders: z.number().int(), gross: z.number() })),
  backlog: z.object({ pendingReviews: z.number().int(), openReports: z.number().int(), pendingSettlement: z.number() }),
})

export const AdminMarketReviewQueueResponseSchema = z.object({ items: z.array(AdminMarketReviewQueueItemSchema), nextCursor: z.string().optional() })
export const AdminMarketVersionDetailResponseSchema = z.object({ item: AdminMarketVersionDetailSchema })
export const AdminMarketListingListResponseSchema = z.object({ items: z.array(AdminMarketListingSchema), nextCursor: z.string().optional() })
export const AdminMarketListingResponseSchema = z.object({ item: AdminMarketListingSchema })
export const AdminMarketOrderListResponseSchema = z.object({ items: z.array(AdminMarketOrderSchema), nextCursor: z.string().optional() })
export const AdminMarketOrderResponseSchema = z.object({ item: AdminMarketOrderSchema })
export const AdminMarketReportListResponseSchema = z.object({ items: z.array(AdminMarketReportSchema), nextCursor: z.string().optional() })
export const AdminMarketReportResponseSchema = z.object({ item: AdminMarketReportSchema })
export const AdminMarketTagsResponseSchema = z.object({ items: z.array(MarketTagSchema) })
export const AdminMarketTagResponseSchema = z.object({ item: MarketTagSchema })

export type MarketKind = z.infer<typeof MarketKindSchema>
export type MarketLocale = z.infer<typeof MarketLocaleSchema>
export type MarketListingStatus = z.infer<typeof MarketListingStatusSchema>
export type MarketVisibility = z.infer<typeof MarketVisibilitySchema>
export type MarketVersionStatus = z.infer<typeof MarketVersionStatusSchema>
export type MarketPurchaseStatus = z.infer<typeof MarketPurchaseStatusSchema>
export type MarketSettlementStatus = z.infer<typeof MarketSettlementStatusSchema>
export type MarketSort = z.infer<typeof MarketSortSchema>
export type MarketTagScope = z.infer<typeof MarketTagScopeSchema>
export type MarketReportReason = z.infer<typeof MarketReportReasonSchema>
export type MarketReportTarget = z.infer<typeof MarketReportTargetSchema>
export type MarketReportStatus = z.infer<typeof MarketReportStatusSchema>
export type MarketReportAction = z.infer<typeof MarketReportActionSchema>
export type MarketRiskFlag = z.infer<typeof MarketRiskFlagSchema>
export type MarketPolicy = z.infer<typeof MarketPolicySchema>
export type MarketPolicyView = z.infer<typeof MarketPolicyViewSchema>
export type SaveMarketPolicy = z.infer<typeof SaveMarketPolicySchema>
export type MarketAccess = z.infer<typeof MarketAccessSchema>
export type MarketTag = z.infer<typeof MarketTagSchema>
export type SaveMarketTag = z.input<typeof SaveMarketTagSchema>
export type MarketPublicTag = z.infer<typeof MarketPublicTagSchema>
export type MarketCover = z.infer<typeof MarketCoverSchema>
export type MarketCoverTemplate = z.infer<typeof MarketCoverTemplateSchema>
export type MarketTrialScope = z.infer<typeof MarketTrialScopeSchema>
export type MarketExample = z.infer<typeof MarketExampleSchema>
export type MarketDraft = z.infer<typeof MarketDraftSchema>
export type CreateMarketListing = z.input<typeof CreateMarketListingSchema>
export type MarketStudioContent = z.infer<typeof MarketStudioContentSchema>
export type MarketScriptContent = z.infer<typeof MarketScriptContentSchema>
export type MarketContent = z.infer<typeof MarketContentSchema>
export type MarketCoverage = z.infer<typeof MarketCoverageSchema>
export type MarketSourcePackage = z.infer<typeof MarketSourcePackageSchema>
export type MarketCoverUrls = z.infer<typeof MarketCoverUrlsSchema>
export type MarketListingCard = z.infer<typeof MarketListingCardSchema>
export type MarketVersionSummary = z.infer<typeof MarketVersionSummarySchema>
export type MarketReview = z.infer<typeof MarketReviewSchema>
export type MarketListingDetail = z.infer<typeof MarketListingDetailSchema>
export type MarketListQuery = z.infer<typeof MarketListQuerySchema>
export type MarketListQueryInput = z.input<typeof MarketListQuerySchema>
export type MarketListResponse = z.infer<typeof MarketListResponseSchema>
export type MarketPurchase = z.infer<typeof MarketPurchaseSchema>
export type MarketPurchaseListQuery = z.infer<typeof MarketPurchaseListQuerySchema>
export type MarketPurchaseListQueryInput = z.input<typeof MarketPurchaseListQuerySchema>
export type MarketSellerListing = z.infer<typeof MarketSellerListingSchema>
export type MarketSellerListingDetail = z.infer<typeof MarketSellerListingDetailSchema>
export type MarketSellerOverview = z.infer<typeof MarketSellerOverviewSchema>
export type MarketSellerOrder = z.infer<typeof MarketSellerOrderSchema>
export type MarketTrial = z.infer<typeof MarketTrialSchema>
export type UpsertMarketReview = z.input<typeof UpsertMarketReviewSchema>
export type CreateMarketReport = z.input<typeof CreateMarketReportSchema>
export type MarketReport = z.infer<typeof MarketReportSchema>
export type AdminMarketAccount = z.infer<typeof AdminMarketAccountSchema>
export type AdminMarketReviewQueueItem = z.infer<typeof AdminMarketReviewQueueItemSchema>
export type AdminMarketVersionDetail = z.infer<typeof AdminMarketVersionDetailSchema>
export type AdminMarketListing = z.infer<typeof AdminMarketListingSchema>
export type AdminMarketListingQuery = z.infer<typeof AdminMarketListingQuerySchema>
export type AdminMarketListingQueryInput = z.input<typeof AdminMarketListingQuerySchema>
export type AdminMarketListingAction = z.input<typeof AdminMarketListingActionSchema>
export type AdminMarketReviewDecision = z.infer<typeof AdminMarketReviewDecisionSchema>
export type AdminMarketOrder = z.infer<typeof AdminMarketOrderSchema>
export type AdminMarketOrderQuery = z.infer<typeof AdminMarketOrderQuerySchema>
export type AdminMarketOrderQueryInput = z.input<typeof AdminMarketOrderQuerySchema>
export type AdminMarketReport = z.infer<typeof AdminMarketReportSchema>
export type AdminMarketReportQuery = z.infer<typeof AdminMarketReportQuerySchema>
export type AdminMarketReportQueryInput = z.input<typeof AdminMarketReportQuerySchema>
export type ResolveMarketReport = z.input<typeof ResolveMarketReportSchema>
export type MarketAnalyticsQuery = z.infer<typeof MarketAnalyticsQuerySchema>
export type MarketAnalytics = z.infer<typeof MarketAnalyticsSchema>
