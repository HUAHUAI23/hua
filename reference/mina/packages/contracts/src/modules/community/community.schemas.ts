/** The community page: the platform's own channels (a WeChat group, a Douyin account) shown as QR codes. */
import { z } from 'zod'

const IsoDateTime = z.string().datetime({ offset: true })
const Id = z.string().min(1).max(200)

export const CommunityChannelKindSchema = z.enum(['wechat_group', 'douyin'])

/** How long a code stays valid, counted from when its image was last replaced. */
export const CommunityValiditySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('days'), days: z.number().int().min(1).max(365) }),
  z.object({ kind: z.literal('forever') }),
  z.object({ kind: z.literal('until'), at: IsoDateTime }),
])

/** The square cut from the source image, in source pixels; kept so the cut can be adjusted later. */
export const CommunityCropSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  size: z.number().positive(),
})

const MediaRefSchema = z.object({ mediaObjectId: Id, ownerAccountId: Id })

export const CommunityImageSchema = z.object({
  /** The cut-out code the page shows. */
  qr: MediaRefSchema,
  /** The uploaded original, to cut again from. */
  source: MediaRefSchema,
  crop: CommunityCropSchema,
  /** When the original was replaced: validity counts from here. */
  updatedAt: IsoDateTime,
})

export const CommunityChannelSchema = z.object({
  kind: CommunityChannelKindSchema,
  enabled: z.boolean(),
  /** The account number shown beside the code (the Douyin number); empty for none. */
  handle: z.string().trim().max(40),
  image: CommunityImageSchema.nullable(),
  validity: CommunityValiditySchema,
})

const uniqueKinds = (channels: ReadonlyArray<{ kind: string }>) => new Set(channels.map(channel => channel.kind)).size === channels.length

export const CommunityConfigSchema = z.object({
  channels: z.array(CommunityChannelSchema).max(8).refine(uniqueKinds, 'Each channel appears once.'),
})

/** What the administrator sends: images by id; the server records owners and replacement times. */
export const SaveCommunityChannelSchema = CommunityChannelSchema.omit({ image: true }).extend({
  image: z.object({ qrMediaObjectId: Id, sourceMediaObjectId: Id, crop: CommunityCropSchema }).nullable(),
})
export const SaveCommunityConfigSchema = z.object({
  channels: z.array(SaveCommunityChannelSchema).max(8).refine(uniqueKinds, 'Each channel appears once.'),
  expectedRevision: z.number().int().nonnegative(),
})

export const AdminCommunityChannelSchema = CommunityChannelSchema.extend({
  /** When the code stops being valid; null for codes that do not expire or have no image. */
  validUntil: IsoDateTime.nullable(),
  expired: z.boolean(),
  qrUrl: z.string().nullable(),
})
export const AdminCommunityViewSchema = z.object({
  channels: z.array(AdminCommunityChannelSchema),
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTime.optional(),
})
export const AdminCommunityViewResponseSchema = z.object({ item: AdminCommunityViewSchema })

/** One channel as visitors see it. An expired code is announced, never shown. */
export const PublicCommunityChannelSchema = z.object({
  kind: CommunityChannelKindSchema,
  handle: z.string(),
  imageUrl: z.string().nullable(),
  expired: z.boolean(),
})
export const PublicCommunitySchema = z.object({ channels: z.array(PublicCommunityChannelSchema) })
export const PublicCommunityResponseSchema = z.object({ item: PublicCommunitySchema })
export const CommunityChannelParamsSchema = z.object({ kind: CommunityChannelKindSchema })

export type CommunityChannelKind = z.infer<typeof CommunityChannelKindSchema>
export type CommunityValidity = z.infer<typeof CommunityValiditySchema>
export type CommunityCrop = z.infer<typeof CommunityCropSchema>
export type CommunityImage = z.infer<typeof CommunityImageSchema>
export type CommunityChannel = z.infer<typeof CommunityChannelSchema>
export type CommunityConfig = z.infer<typeof CommunityConfigSchema>
export type SaveCommunityChannel = z.infer<typeof SaveCommunityChannelSchema>
export type SaveCommunityConfig = z.infer<typeof SaveCommunityConfigSchema>
export type AdminCommunityChannel = z.infer<typeof AdminCommunityChannelSchema>
export type AdminCommunityView = z.infer<typeof AdminCommunityViewSchema>
export type PublicCommunityChannel = z.infer<typeof PublicCommunityChannelSchema>
export type PublicCommunity = z.infer<typeof PublicCommunitySchema>
