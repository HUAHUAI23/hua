/**
 * 真人素材备案 (media review): before a real-person video task runs, its reference media are
 * registered with the upstream that will generate the video, and the task sends the registered
 * references instead of the original URLs. A registration only exists in the upstream account that
 * made it, so it is configured on a connection and carried out the way that connection's upstream
 * (渠道) does it. See docs/design/media-review.
 *
 * Only what both sides share lives here: each upstream's configuration shape, the binding a
 * connection shows, the error codes the interface tells apart, and real-person availability.
 */
import { z } from 'zod'

import { AiUpstreamSchema, type AiUpstream } from '../../schemas/ai-upstreams'

/** What the interface needs to tell apart; everything an upstream answers is reduced to one of these. */
export const MEDIA_REVIEW_ERROR_CODES = [
  /** The review credentials are wrong. */
  'auth_failed',
  /** The credentials work but may not do this, or the account lacks the entitlement. */
  'permission_denied',
  /** The space registrations go to could not be prepared, or is gone. */
  'space_unavailable',
  /** The upstream refused this media; retrying the same file will not help. */
  'rejected',
  /** The upstream could not read the source file. */
  'source_unreachable',
  /** Network, rate limit or a server error; worth retrying. */
  'transient',
] as const
export const MediaReviewErrorCodeSchema = z.enum(MEDIA_REVIEW_ERROR_CODES)

/** A connection a binding belongs to: a platform connection, or a personal one by credential (not version). */
export const MediaReviewConnectionTypeSchema = z.enum(['platform_channel', 'account_credential'])
export const MediaReviewConnectionSchema = z.object({
  type: MediaReviewConnectionTypeSchema,
  id: z.string().min(1),
})

export const VOLCENGINE_REVIEW_DEFAULT_REGION = 'cn-beijing'
export const VOLCENGINE_REVIEW_DEFAULT_PROJECT = 'default'

/**
 * Volcengine's own API: the private asset library, reached with an Access Key pair (not the API key)
 * and one shared AIGC asset group per project. The region becomes part of the OpenAPI host, so it is
 * held to the shape of a region id.
 */
export const VolcengineReviewConfigSchema = z.object({
  region: z.string().trim().regex(/^[a-z]{2}-[a-z0-9-]{2,40}$/).default(VOLCENGINE_REVIEW_DEFAULT_REGION),
  projectName: z.string().trim().min(1).max(64).default(VOLCENGINE_REVIEW_DEFAULT_PROJECT),
  /** An existing asset group to use instead of the one the system finds or creates. */
  groupId: z.string().trim().min(1).max(128).optional(),
})
export const VolcengineReviewSecretSchema = z.object({
  accessKeyId: z.string().trim().min(8).max(256),
  secretAccessKey: z.string().trim().min(8).max(256),
})

/** 蘑菇云 registers with the connection's own key at its own host: there is nothing to set. */
export const MoguReviewConfigSchema = z.object({}).strict()

/** Saving a connection's review settings. Leaving out the secret keeps the saved one. */
export const SaveMediaReviewBindingSchema = z.discriminatedUnion('upstream', [
  z.object({
    upstream: z.literal('volcengine'),
    config: VolcengineReviewConfigSchema,
    secret: VolcengineReviewSecretSchema.optional(),
  }),
  z.object({ upstream: z.literal('mogu'), config: MoguReviewConfigSchema.default({}) }),
])

/** The upstreams whose connections can review media; one entry per member of the union above. */
export const REVIEWABLE_UPSTREAMS = SaveMediaReviewBindingSchema.options.map(option => option.shape.upstream.value)
export const isReviewableUpstream = (upstream: AiUpstream | undefined): boolean =>
  Boolean(upstream && (REVIEWABLE_UPSTREAMS as readonly string[]).includes(upstream))

/** Upstreams whose review uses the connection's own key: nothing to fill in, only on or off. */
export const reviewUsesConnectionKey = (upstream: AiUpstream | undefined): boolean =>
  SaveMediaReviewBindingSchema.options.some(option => option.shape.upstream.value === upstream && !('secret' in option.shape))

export const MediaReviewBindingStatusSchema = z.enum(['checking', 'ready', 'unavailable'])

/**
 * What the upstream answered when a binding stopped working, so the reason can be read later: the
 * call that failed, the upstream's own error code and message, and its request id for support.
 */
export const MediaReviewFailureDetailSchema = z.object({
  action: z.string().max(60).optional(),
  httpStatus: z.number().int().min(0).max(599).optional(),
  upstreamCode: z.string().max(160).optional(),
  message: z.string().max(500).optional(),
  requestId: z.string().max(200).optional(),
  at: z.string().datetime(),
})

const bindingBase = {
  connection: MediaReviewConnectionSchema,
  keyPreview: z.string().optional(),
  status: MediaReviewBindingStatusSchema,
  errorCode: MediaReviewErrorCodeSchema.optional(),
  /** The upstream's own answer behind `errorCode`, when the binding stopped working. */
  errorDetail: MediaReviewFailureDetailSchema.optional(),
  /** Where registrations go, as a person recognizes it (the asset group's name or id). */
  spaceLabel: z.string().optional(),
  checkedAt: z.string().datetime().optional(),
}

export const MediaReviewBindingSchema = z.discriminatedUnion('upstream', [
  z.object({ ...bindingBase, upstream: z.literal('volcengine'), config: VolcengineReviewConfigSchema }),
  z.object({ ...bindingBase, upstream: z.literal('mogu'), config: MoguReviewConfigSchema }),
])

export const MediaReviewBindingResponseSchema = z.object({ item: MediaReviewBindingSchema })
export const MediaReviewBindingListResponseSchema = z.object({ items: z.array(MediaReviewBindingSchema) })
export const MediaReviewCredentialParamsSchema = z.object({ credentialId: z.string().min(1) })
export const MediaReviewChannelParamsSchema = z.object({ channelId: z.string().min(1) })
export const DeleteMediaReviewBindingResponseSchema = z.object({ success: z.literal(true) })

/**
 * Whether real-person mode can be turned on: the account's video pool needs a connection whose review
 * is ready and whose upstream can carry reviewed media for some model.
 */
export const RealPersonUnavailableReasonSchema = z.enum([
  /** No connection of the pool has review settings. */
  'not_configured',
  /** Review is configured but not working; `errorCode` says why. */
  'unavailable',
  /** The pool's connections go through upstreams that cannot review media. */
  'unsupported',
])

export const MediaReviewAvailabilitySchema = z.object({
  available: z.boolean(),
  /** Which pool new video tasks use: the platform's connections or the account's own. */
  source: z.enum(['platform', 'account']),
  /** The video models real-person tasks can use right now. */
  models: z.array(z.object({ provider: z.string().min(1), model: z.string().min(1) })),
  reason: RealPersonUnavailableReasonSchema.optional(),
  errorCode: MediaReviewErrorCodeSchema.optional(),
  /** The upstream whose review reported `errorCode`, so the reason names the right service. */
  errorUpstream: AiUpstreamSchema.optional(),
})

export type MediaReviewAvailability = z.infer<typeof MediaReviewAvailabilitySchema>
export type MediaReviewBinding = z.infer<typeof MediaReviewBindingSchema>
export type MediaReviewBindingStatus = z.infer<typeof MediaReviewBindingStatusSchema>
export type MediaReviewFailureDetail = z.infer<typeof MediaReviewFailureDetailSchema>
export type MediaReviewConnection = z.infer<typeof MediaReviewConnectionSchema>
export type MediaReviewConnectionType = z.infer<typeof MediaReviewConnectionTypeSchema>
export type MediaReviewErrorCode = z.infer<typeof MediaReviewErrorCodeSchema>
export type RealPersonUnavailableReason = z.infer<typeof RealPersonUnavailableReasonSchema>
export type SaveMediaReviewBinding = z.infer<typeof SaveMediaReviewBindingSchema>
export type MoguReviewConfig = z.infer<typeof MoguReviewConfigSchema>
export type VolcengineReviewConfig = z.infer<typeof VolcengineReviewConfigSchema>
export type VolcengineReviewSecret = z.infer<typeof VolcengineReviewSecretSchema>
