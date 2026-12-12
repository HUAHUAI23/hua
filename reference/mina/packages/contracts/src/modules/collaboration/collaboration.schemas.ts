import { z } from 'zod'

import { IsoDateTimeSchema } from '../tasks/task.schemas'

/**
 * Effective role a user holds on a resource. `owner` is implicit (derived
 * from the resource's owning account) and is never stored as a grant.
 */
export const CollaborationRoleSchema = z.enum(['viewer', 'editor', 'owner'])

/** Role that can actually be granted to a collaborator or carried by a share link. */
export const CollaborationGrantRoleSchema = z.enum(['viewer', 'editor'])

export const CollaborationResourceTypeSchema = z.enum(['project', 'workflow'])

/** Where a collaborator's access comes from, for roster display. */
export const CollaboratorSourceSchema = z.enum(['owner', 'direct', 'inherited'])

export const CollaboratorSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1),
  email: z.string().email().optional(),
  avatarUpdatedAt: IsoDateTimeSchema.optional(),
  role: CollaborationRoleSchema,
  source: CollaboratorSourceSchema,
  invitedByUserId: z.string().min(1).optional(),
  createdAt: z.string().datetime().optional(),
})

export const CollaboratorListResponseSchema = z.object({
  resourceType: CollaborationResourceTypeSchema,
  resourceId: z.string().min(1),
  viewerRole: CollaborationRoleSchema,
  collaborators: z.array(CollaboratorSchema),
})

export const CreateInviteInputSchema = z.object({
  resourceType: CollaborationResourceTypeSchema,
  resourceId: z.string().min(1),
  role: CollaborationGrantRoleSchema,
  expiresInHours: z.number().int().positive().max(24 * 365).optional(),
  maxUses: z.number().int().positive().max(10_000).optional(),
})

/** Persisted invite metadata. The raw token is only ever returned on create. */
export const InviteSchema = z.object({
  id: z.string().min(1),
  resourceType: CollaborationResourceTypeSchema,
  resourceId: z.string().min(1),
  role: CollaborationGrantRoleSchema,
  createdByUserId: z.string().min(1),
  expiresAt: z.string().datetime().optional(),
  maxUses: z.number().int().positive().optional(),
  usedCount: z.number().int().min(0),
  revokedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const CreatedInviteSchema = InviteSchema.extend({
  /** Opaque bearer token; shown exactly once at creation time. */
  token: z.string().min(1),
})

export const InviteResponseSchema = z.object({ item: CreatedInviteSchema })
export const InviteListResponseSchema = z.object({ items: z.array(InviteSchema) })

export const AcceptInviteResponseSchema = z.object({
  resourceType: CollaborationResourceTypeSchema,
  resourceId: z.string().min(1),
  role: CollaborationRoleSchema,
})

/** A resource reference shared by collaborator/invite read endpoints. */
export const ResourceRefQuerySchema = z.object({
  resourceType: CollaborationResourceTypeSchema,
  resourceId: z.string().min(1),
})

export const UserAvatarContentQuerySchema = ResourceRefQuerySchema.extend({
  v: IsoDateTimeSchema.optional(),
  _r: z.string().optional(),
})

export const UpdateCollaboratorInputSchema = ResourceRefQuerySchema.extend({
  userId: z.string().min(1),
  role: CollaborationGrantRoleSchema,
})

export const RemoveCollaboratorInputSchema = ResourceRefQuerySchema.extend({
  userId: z.string().min(1),
})

export const ListInvitesQuerySchema = ResourceRefQuerySchema

export const InviteTokenParamsSchema = z.object({
  token: z.string().min(1),
})

export const InviteIdParamsSchema = z.object({
  id: z.string().min(1),
})

export const RemoveCollaboratorResponseSchema = z.object({ success: z.literal(true) })
export const RevokeInviteResponseSchema = z.object({ success: z.literal(true) })

export type CollaborationRole = z.infer<typeof CollaborationRoleSchema>
export type CollaborationGrantRole = z.infer<typeof CollaborationGrantRoleSchema>
export type CollaborationResourceType = z.infer<typeof CollaborationResourceTypeSchema>
export type CollaboratorSource = z.infer<typeof CollaboratorSourceSchema>
export type Collaborator = z.infer<typeof CollaboratorSchema>
export type CollaboratorListResponse = z.infer<typeof CollaboratorListResponseSchema>
export type CreateInviteInput = z.infer<typeof CreateInviteInputSchema>
export type Invite = z.infer<typeof InviteSchema>
export type CreatedInvite = z.infer<typeof CreatedInviteSchema>
export type InviteResponse = z.infer<typeof InviteResponseSchema>
export type InviteListResponse = z.infer<typeof InviteListResponseSchema>
export type AcceptInviteResponse = z.infer<typeof AcceptInviteResponseSchema>
export type UpdateCollaboratorInput = z.infer<typeof UpdateCollaboratorInputSchema>
export type RemoveCollaboratorInput = z.infer<typeof RemoveCollaboratorInputSchema>
export type ResourceRefQuery = z.infer<typeof ResourceRefQuerySchema>
export type UserAvatarContentQuery = z.infer<typeof UserAvatarContentQuerySchema>
export type ListInvitesQuery = z.infer<typeof ListInvitesQuerySchema>
export type RemoveCollaboratorResponse = z.infer<typeof RemoveCollaboratorResponseSchema>
export type RevokeInviteResponse = z.infer<typeof RevokeInviteResponseSchema>

/** Role precedence for resolving the strongest grant across sources. */
export const COLLABORATION_ROLE_RANK: Record<CollaborationRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
}

export const maxCollaborationRole = (
  a: CollaborationRole,
  b: CollaborationRole,
): CollaborationRole => (COLLABORATION_ROLE_RANK[a] >= COLLABORATION_ROLE_RANK[b] ? a : b)

export const hasCollaborationRole = (
  actual: CollaborationRole,
  required: CollaborationRole,
): boolean => COLLABORATION_ROLE_RANK[actual] >= COLLABORATION_ROLE_RANK[required]
