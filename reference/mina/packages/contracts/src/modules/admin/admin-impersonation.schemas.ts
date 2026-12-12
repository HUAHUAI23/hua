import { z } from 'zod'

import { IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * A one-time sign-in link for someone else's account, issued by an
 * administrator for support. The token is a credential: it is returned exactly
 * once, at creation, and only its hash is stored — the same contract as a
 * session token.
 */
export const CreateAdminImpersonationLinkSchema = z.object({
  /** How long the link may be redeemed for. Not how long the session lasts. */
  expiresInMinutes: z.number().int().min(1).max(120).default(15),
  reason: z.string().trim().min(1).max(500),
})

export const AdminImpersonationGrantSchema = z.object({
  createdAt: IsoDateTimeSchema,
  createdByUserId: z.string().min(1),
  expiresAt: IsoDateTimeSchema,
  id: z.string().min(1),
  reason: z.string().min(1),
  targetUserId: z.string().min(1),
  /** Present once the link has been opened; a link is good for one sign-in. */
  usedAt: IsoDateTimeSchema.optional(),
})

/** The creation response, and the only place the token is ever readable. */
export const AdminImpersonationLinkSchema = AdminImpersonationGrantSchema.extend({
  token: z.string().min(32),
})

export const AdminImpersonationLinkResponseSchema = z.object({ item: AdminImpersonationLinkSchema })
export const AdminImpersonationGrantListResponseSchema = z.object({
  items: z.array(AdminImpersonationGrantSchema),
})
export const AdminImpersonationGrantParamsSchema = z.object({
  grantId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
})

/** Redeeming the link. Public on purpose: the token is the whole credential. */
export const RedeemImpersonationLinkSchema = z.object({
  token: z.string().min(32).max(512),
})

export type AdminImpersonationGrant = z.infer<typeof AdminImpersonationGrantSchema>
export type AdminImpersonationGrantListResponse = z.infer<typeof AdminImpersonationGrantListResponseSchema>
export type AdminImpersonationLink = z.infer<typeof AdminImpersonationLinkSchema>
export type AdminImpersonationLinkResponse = z.infer<typeof AdminImpersonationLinkResponseSchema>
export type CreateAdminImpersonationLinkInput = z.infer<typeof CreateAdminImpersonationLinkSchema>
export type RedeemImpersonationLinkInput = z.infer<typeof RedeemImpersonationLinkSchema>
