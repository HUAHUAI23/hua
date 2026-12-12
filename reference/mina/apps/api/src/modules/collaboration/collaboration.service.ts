import {
  COLLABORATION_ROLE_RANK,
  type AcceptInviteResponse,
  type Collaborator,
  type CollaboratorListResponse,
  type CreateInviteInput,
  type CreatedInvite,
  type Invite,
  type ListInvitesQuery,
  type CollaborationResourceType,
  type CollaborationRole,
} from '@mina/contracts/modules/collaboration'

import type { ApiErrorMessageKey } from '@mina/i18n'

import { HttpError } from '../../lib/http/http-error'
import {
  grantFromProjectFacts,
  grantFromWorkflowFacts,
  type AccessAuthorizer,
  type AccessGrant,
} from './access-authorizer'
import type { CollaborationRepository, InviteRecord } from './collaboration.repository'
import { createInviteToken, hashInviteToken } from './collaboration-token'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const inviteDto = (record: InviteRecord): Invite => ({
  id: record.id,
  resourceType: record.resourceType,
  resourceId: record.resourceId,
  role: record.role,
  createdByUserId: record.createdByUserId,
  usedCount: record.usedCount,
  ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
  ...(record.maxUses !== undefined ? { maxUses: record.maxUses } : {}),
  ...(record.revokedAt ? { revokedAt: record.revokedAt } : {}),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
})

/** Fans out a live access-change signal to the affected canvases' event streams. */
export interface CollaborationAccessChangePublisher {
  publishWorkflowAccessChanged(input: {
    accountId: string
    role: CollaborationRole | null
    userId: string
    workflowIds: string[]
  }): void
}

export class CollaborationService {
  constructor(
    private readonly repository: CollaborationRepository,
    private readonly authorizer: AccessAuthorizer,
    private readonly accessChangePublisher?: CollaborationAccessChangePublisher,
  ) {}

  async listCollaborators(
    userId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<CollaboratorListResponse> {
    const grant = await this.resolveAccess(userId, resourceType, resourceId)

    const direct = await this.repository.listCollaborators(resourceType, resourceId)
    const inherited =
      resourceType === 'workflow'
        ? await this.repository.listInheritedProjectCollaborators(resourceId)
        : []

    const byUser = new Map<string, Collaborator>()
    byUser.set(grant.ownerUserId, {
      userId: grant.ownerUserId,
      displayName: grant.ownerUserId,
      role: 'owner',
      source: 'owner',
    })
    for (const item of direct) {
      if (byUser.has(item.userId)) {
        continue
      }
      byUser.set(item.userId, {
        userId: item.userId,
        displayName: item.userId,
        role: item.role,
        source: 'direct',
        ...(item.invitedByUserId ? { invitedByUserId: item.invitedByUserId } : {}),
        createdAt: item.createdAt,
      })
    }
    for (const item of inherited) {
      if (byUser.has(item.userId)) {
        continue
      }
      byUser.set(item.userId, {
        userId: item.userId,
        displayName: item.userId,
        role: item.role,
        source: 'inherited',
        ...(item.invitedByUserId ? { invitedByUserId: item.invitedByUserId } : {}),
        createdAt: item.createdAt,
      })
    }

    const profiles = await this.repository.listUsers([...byUser.keys()])
    const profileById = new Map(profiles.map((profile) => [profile.userId, profile]))
    const collaborators = [...byUser.values()].map((collaborator) => {
      const profile = profileById.get(collaborator.userId)
      return profile
        ? {
            ...collaborator,
            displayName: profile.displayName,
            ...(profile.email ? { email: profile.email } : {}),
            ...(profile.avatarUpdatedAt ? { avatarUpdatedAt: profile.avatarUpdatedAt } : {}),
          }
        : collaborator
    })

    return {
      resourceType,
      resourceId,
      viewerRole: grant.role,
      collaborators,
    }
  }

  async updateCollaboratorRole(
    actorUserId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
    targetUserId: string,
    role: 'viewer' | 'editor',
  ): Promise<CollaboratorListResponse> {
    const grant = await this.requireRole(actorUserId, resourceType, resourceId, 'owner')
    if (targetUserId === grant.ownerUserId) {
      throw this.cannotModifyOwner()
    }
    await this.repository.upsertCollaborator({
      resourceType,
      resourceId,
      userId: targetUserId,
      role,
      timestamp: nowIso(),
    })
    await this.publishAccessChanged(resourceType, resourceId, targetUserId, role, grant.ownerAccountId)
    return this.listCollaborators(actorUserId, resourceType, resourceId)
  }

  async removeCollaborator(
    actorUserId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
    targetUserId: string,
  ): Promise<void> {
    const grant =
      actorUserId === targetUserId
        ? // Self-leave: any collaborator may drop their own direct grant.
          await this.resolveAccess(actorUserId, resourceType, resourceId)
        : await this.requireRole(actorUserId, resourceType, resourceId, 'owner')
    if (actorUserId !== targetUserId && targetUserId === grant.ownerUserId) {
      throw this.cannotModifyOwner()
    }
    const removed = await this.repository.removeCollaborator(resourceType, resourceId, targetUserId)
    if (!removed) {
      throw new HttpError(404, 'COLLABORATION_COLLABORATOR_NOT_FOUND', {
        fallbackMessage: 'Collaborator not found.',
        messageKey: 'api_error_collaboration_collaborator_not_found',
      })
    }
    await this.publishAccessChanged(resourceType, resourceId, targetUserId, null, grant.ownerAccountId)
  }

  async createInvite(actorUserId: string, input: CreateInviteInput): Promise<CreatedInvite> {
    const grant = await this.requireRole(actorUserId, input.resourceType, input.resourceId, 'owner')
    const token = createInviteToken()
    const expiresAt = input.expiresInHours
      ? new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000).toISOString()
      : undefined
    const record = await this.repository.createInvite({
      id: createId('collab_invite'),
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      accountId: grant.ownerAccountId,
      role: input.role,
      tokenHash: hashInviteToken(token),
      createdByUserId: actorUserId,
      timestamp: nowIso(),
      ...(expiresAt ? { expiresAt } : {}),
      ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
    })
    return { ...inviteDto(record), token }
  }

  async listInvites(actorUserId: string, query: ListInvitesQuery): Promise<Invite[]> {
    await this.requireRole(actorUserId, query.resourceType, query.resourceId, 'owner')
    const records = await this.repository.listActiveInvites(query.resourceType, query.resourceId)
    return records.map(inviteDto)
  }

  async revokeInvite(actorUserId: string, inviteId: string): Promise<void> {
    const invite = await this.repository.findInviteById(inviteId)
    if (!invite) {
      throw this.inviteNotFound()
    }
    await this.requireRole(actorUserId, invite.resourceType, invite.resourceId, 'owner')
    const revoked = await this.repository.revokeInvite(inviteId, nowIso())
    if (!revoked) {
      throw this.inviteNotFound()
    }
  }

  async acceptInvite(actorUserId: string, token: string): Promise<AcceptInviteResponse> {
    const invite = await this.repository.findInviteByTokenHash(hashInviteToken(token))
    if (!invite) {
      throw this.inviteInvalid()
    }
    if (invite.revokedAt) {
      throw this.inviteUnavailable('api_error_collaboration_invite_revoked', 'This share link has been revoked.')
    }
    if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.inviteUnavailable('api_error_collaboration_invite_expired', 'This share link has expired.')
    }

    const existing = await this.resolveExistingAccess(actorUserId, invite.resourceType, invite.resourceId)
    if (existing === 'resource-missing') {
      // The underlying resource was deleted after the link was created.
      throw this.inviteInvalid()
    }
    if (existing && COLLABORATION_ROLE_RANK[existing.role] >= COLLABORATION_ROLE_RANK[invite.role]) {
      // Already has equal-or-greater access; accepting is a no-op and burns no use.
      return { resourceType: invite.resourceType, resourceId: invite.resourceId, role: existing.role }
    }

    const claimed = await this.repository.acceptInviteGrant({
      inviteId: invite.id,
      resourceType: invite.resourceType,
      resourceId: invite.resourceId,
      userId: actorUserId,
      role: invite.role,
      invitedByUserId: invite.createdByUserId,
      timestamp: nowIso(),
    })
    if (!claimed) {
      throw this.inviteUnavailable('api_error_collaboration_invite_exhausted', 'This share link is no longer available.')
    }
    return { resourceType: invite.resourceType, resourceId: invite.resourceId, role: invite.role }
  }

  // --- helpers -----------------------------------------------------------

  private resolveAccess(
    userId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<AccessGrant> {
    return resourceType === 'workflow'
      ? this.authorizer.resolveWorkflowAccess(userId, resourceId)
      : this.authorizer.resolveProjectAccess(userId, resourceId)
  }

  private requireRole(
    userId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
    min: CollaborationRole,
  ): Promise<AccessGrant> {
    return resourceType === 'workflow'
      ? this.authorizer.requireWorkflowRole(userId, resourceId, min)
      : this.authorizer.requireProjectRole(userId, resourceId, min)
  }

  /**
   * Distinguishes "resource gone" from "user simply has no grant yet" (the
   * normal pre-accept state). Returns `'resource-missing'` only when the
   * underlying project/canvas no longer exists.
   */
  private async resolveExistingAccess(
    userId: string,
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<AccessGrant | undefined | 'resource-missing'> {
    if (resourceType === 'workflow') {
      const facts = await this.repository.getWorkflowAccessFacts(userId, resourceId)
      return facts ? grantFromWorkflowFacts(userId, facts) : 'resource-missing'
    }
    const facts = await this.repository.getProjectAccessFacts(userId, resourceId)
    return facts ? grantFromProjectFacts(userId, facts) : 'resource-missing'
  }

  private async publishAccessChanged(
    resourceType: CollaborationResourceType,
    resourceId: string,
    userId: string,
    role: CollaborationRole | null,
    accountId: string,
  ): Promise<void> {
    if (!this.accessChangePublisher) {
      return
    }
    const workflowIds =
      resourceType === 'workflow' ? [resourceId] : await this.repository.listWorkflowIdsForProject(resourceId)
    if (workflowIds.length === 0) {
      return
    }
    this.accessChangePublisher.publishWorkflowAccessChanged({ accountId, role, userId, workflowIds })
  }

  private cannotModifyOwner(): HttpError {
    return new HttpError(409, 'COLLABORATION_CANNOT_MODIFY_OWNER', {
      fallbackMessage: 'The resource owner role cannot be changed.',
      messageKey: 'api_error_collaboration_cannot_modify_owner',
    })
  }

  private inviteNotFound(): HttpError {
    return new HttpError(404, 'COLLABORATION_INVITE_NOT_FOUND', {
      fallbackMessage: 'Share link not found.',
      messageKey: 'api_error_collaboration_invite_not_found',
    })
  }

  private inviteInvalid(): HttpError {
    return new HttpError(404, 'COLLABORATION_INVITE_INVALID', {
      fallbackMessage: 'This share link is invalid.',
      messageKey: 'api_error_collaboration_invite_invalid',
    })
  }

  private inviteUnavailable(messageKey: ApiErrorMessageKey, fallbackMessage: string): HttpError {
    return new HttpError(410, 'COLLABORATION_INVITE_UNAVAILABLE', { fallbackMessage, messageKey })
  }
}
