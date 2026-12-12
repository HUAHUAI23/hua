import type {
  CollaborationGrantRole,
  CollaborationResourceType,
} from '@mina/contracts/modules/collaboration'

/**
 * Raw access inputs for a single (user, workflow) pair, gathered in one query.
 * The authorizer turns these into an effective role; keeping the repository
 * free of policy keeps the role math pure and unit-testable.
 */
export interface WorkflowAccessFacts {
  ownerAccountId: string
  ownerUserId: string
  directRole?: CollaborationGrantRole
  projectOwnerUserId?: string
  projectDirectRole?: CollaborationGrantRole
}

export interface ProjectAccessFacts {
  ownerAccountId: string
  ownerUserId: string
  directRole?: CollaborationGrantRole
}

export interface CollaboratorGrant {
  userId: string
  role: CollaborationGrantRole
  invitedByUserId?: string
  createdAt: string
}

export interface CollaborationUser {
  userId: string
  displayName: string
  email?: string
  avatarUpdatedAt?: string
}

export interface InviteRecord {
  id: string
  resourceType: CollaborationResourceType
  resourceId: string
  accountId: string
  role: CollaborationGrantRole
  createdByUserId: string
  expiresAt?: string
  maxUses?: number
  usedCount: number
  revokedAt?: string
  createdAt: string
  updatedAt: string
}

export interface CreateInviteRecordInput {
  id: string
  resourceType: CollaborationResourceType
  resourceId: string
  accountId: string
  role: CollaborationGrantRole
  tokenHash: string
  createdByUserId: string
  expiresAt?: string
  maxUses?: number
  timestamp: string
}

export interface UpsertCollaboratorInput {
  resourceType: CollaborationResourceType
  resourceId: string
  userId: string
  role: CollaborationGrantRole
  invitedByUserId?: string
  timestamp: string
}

export interface AcceptInviteGrantInput extends UpsertCollaboratorInput {
  inviteId: string
}

export interface CollaborationRepository {
  // --- access facts ------------------------------------------------------
  getWorkflowAccessFacts(userId: string, workflowId: string): Promise<WorkflowAccessFacts | undefined>
  getProjectAccessFacts(userId: string, projectId: string): Promise<ProjectAccessFacts | undefined>

  // --- grants ------------------------------------------------------------
  upsertCollaborator(input: UpsertCollaboratorInput): Promise<void>
  /** Project ids the user can access through a direct project grant ("shared with me"). */
  listProjectGrantIdsForUser(userId: string): Promise<string[]>
  /** Workflow ids the user can access through a direct workflow grant ("shared with me"). */
  listWorkflowGrantIdsForUser(userId: string): Promise<string[]>
  /**
   * Of the given resource ids, those that have at least one collaborator grant
   * ("shared by me"). Used to mark an owner's own resources that they shared.
   */
  listResourcesWithCollaborators(input: {
    projectIds: string[]
    workflowIds: string[]
  }): Promise<{ projectIds: string[]; workflowIds: string[] }>
  listCollaborators(resourceType: CollaborationResourceType, resourceId: string): Promise<CollaboratorGrant[]>
  /** Project collaborators inherited by a workflow that belongs to a project. */
  listInheritedProjectCollaborators(workflowId: string): Promise<CollaboratorGrant[]>
  /** Workflow ids that belong to a project; used to fan out access-change events to member canvases. */
  listWorkflowIdsForProject(projectId: string): Promise<string[]>
  findCollaborator(
    resourceType: CollaborationResourceType,
    resourceId: string,
    userId: string,
  ): Promise<CollaboratorGrant | undefined>
  removeCollaborator(
    resourceType: CollaborationResourceType,
    resourceId: string,
    userId: string,
  ): Promise<boolean>

  // --- invites -----------------------------------------------------------
  createInvite(input: CreateInviteRecordInput): Promise<InviteRecord>
  findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | undefined>
  findInviteById(id: string): Promise<InviteRecord | undefined>
  listActiveInvites(
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<InviteRecord[]>
  revokeInvite(id: string, revokedAtIso: string): Promise<boolean>
  /** Atomically claims one invite use and writes/raises the collaborator grant. */
  acceptInviteGrant(input: AcceptInviteGrantInput): Promise<boolean>

  // --- users -------------------------------------------------------------
  listUsers(userIds: string[]): Promise<CollaborationUser[]>
}
