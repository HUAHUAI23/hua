import type {
  AcceptInviteGrantInput,
  CollaborationRepository,
  CollaborationUser,
  CollaboratorGrant,
  CreateInviteRecordInput,
  InviteRecord,
  ProjectAccessFacts,
  UpsertCollaboratorInput,
  WorkflowAccessFacts,
} from '../../../modules/collaboration/collaboration.repository'
import type { CollaborationResourceType } from '@mina/contracts/modules/collaboration'
import type { WorkflowDefinitionRepository } from '../../../modules/workflows/repositories/workflow-definition.repository'
import type { FakeAccountsRepository } from '../accounts/fake-accounts.repository'
import type { FakeProjectRepository } from '../projects/fake-project.repository'
import { clone } from '../shared/clone'

type GrantStore = Map<string, Map<string, CollaboratorGrant>>

const upsertInto = (store: GrantStore, resourceId: string, grant: CollaboratorGrant): void => {
  const byUser = store.get(resourceId) ?? new Map<string, CollaboratorGrant>()
  byUser.set(grant.userId, grant)
  store.set(resourceId, byUser)
}

export class FakeCollaborationRepository implements CollaborationRepository {
  readonly #workflowGrants: GrantStore = new Map()
  readonly #projectGrants: GrantStore = new Map()
  readonly #invites = new Map<string, InviteRecord>()
  readonly #inviteIdByTokenHash = new Map<string, string>()

  constructor(
    private readonly workflowDefinitions: WorkflowDefinitionRepository,
    private readonly projects: FakeProjectRepository,
    private readonly accounts: FakeAccountsRepository,
  ) {}

  async getWorkflowAccessFacts(userId: string, workflowId: string): Promise<WorkflowAccessFacts | undefined> {
    const workflow = await this.workflowDefinitions.findById(workflowId)
    if (!workflow) {
      return undefined
    }
    const ownerUserId = (await this.accounts.findAccountById(workflow.accountId))?.ownerUserId
    if (!ownerUserId) {
      return undefined
    }
    const directRole = this.#workflowGrants.get(workflowId)?.get(userId)?.role
    const projectRef = this.projects.getWorkflowProjectRef(workflowId)
    const projectOwnerUserId = projectRef
      ? (await this.accounts.findAccountById(projectRef.accountId))?.ownerUserId
      : undefined
    const projectDirectRole = projectRef
      ? this.#projectGrants.get(projectRef.projectId)?.get(userId)?.role
      : undefined
    return {
      ownerAccountId: workflow.accountId,
      ownerUserId,
      ...(directRole ? { directRole } : {}),
      ...(projectOwnerUserId ? { projectOwnerUserId } : {}),
      ...(projectDirectRole ? { projectDirectRole } : {}),
    }
  }

  async getProjectAccessFacts(userId: string, projectId: string): Promise<ProjectAccessFacts | undefined> {
    const accountId = this.projects.getProjectAccountId(projectId)
    if (!accountId) {
      return undefined
    }
    const ownerUserId = (await this.accounts.findAccountById(accountId))?.ownerUserId
    if (!ownerUserId) {
      return undefined
    }
    const directRole = this.#projectGrants.get(projectId)?.get(userId)?.role
    return {
      ownerAccountId: accountId,
      ownerUserId,
      ...(directRole ? { directRole } : {}),
    }
  }

  async upsertCollaborator(input: UpsertCollaboratorInput): Promise<void> {
    const grant: CollaboratorGrant = {
      userId: input.userId,
      role: input.role,
      ...(input.invitedByUserId ? { invitedByUserId: input.invitedByUserId } : {}),
      createdAt: input.timestamp,
    }
    upsertInto(this.#store(input.resourceType), input.resourceId, grant)
  }

  async listCollaborators(
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<CollaboratorGrant[]> {
    return [...(this.#store(resourceType).get(resourceId)?.values() ?? [])].map(clone)
  }

  async listProjectGrantIdsForUser(userId: string): Promise<string[]> {
    return this.#grantedResourceIds(this.#projectGrants, userId)
  }

  async listWorkflowGrantIdsForUser(userId: string): Promise<string[]> {
    return this.#grantedResourceIds(this.#workflowGrants, userId)
  }

  async listResourcesWithCollaborators(input: {
    projectIds: string[]
    workflowIds: string[]
  }): Promise<{ projectIds: string[]; workflowIds: string[] }> {
    const hasGrant = (store: GrantStore, resourceId: string): boolean =>
      (store.get(resourceId)?.size ?? 0) > 0
    return {
      projectIds: input.projectIds.filter((id) => hasGrant(this.#projectGrants, id)),
      workflowIds: input.workflowIds.filter((id) => hasGrant(this.#workflowGrants, id)),
    }
  }

  async listWorkflowIdsForProject(projectId: string): Promise<string[]> {
    return this.projects.getProjectWorkflowIds(projectId)
  }

  #grantedResourceIds(store: GrantStore, userId: string): string[] {
    const ids: string[] = []
    for (const [resourceId, byUser] of store) {
      if (byUser.has(userId)) {
        ids.push(resourceId)
      }
    }
    return ids
  }

  async listInheritedProjectCollaborators(workflowId: string): Promise<CollaboratorGrant[]> {
    const projectRef = this.projects.getWorkflowProjectRef(workflowId)
    if (!projectRef) {
      return []
    }
    return [...(this.#projectGrants.get(projectRef.projectId)?.values() ?? [])].map(clone)
  }

  async findCollaborator(
    resourceType: CollaborationResourceType,
    resourceId: string,
    userId: string,
  ): Promise<CollaboratorGrant | undefined> {
    const grant = this.#store(resourceType).get(resourceId)?.get(userId)
    return grant ? clone(grant) : undefined
  }

  async removeCollaborator(
    resourceType: CollaborationResourceType,
    resourceId: string,
    userId: string,
  ): Promise<boolean> {
    return this.#store(resourceType).get(resourceId)?.delete(userId) ?? false
  }

  async createInvite(input: CreateInviteRecordInput): Promise<InviteRecord> {
    const record: InviteRecord = {
      id: input.id,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      accountId: input.accountId,
      role: input.role,
      createdByUserId: input.createdByUserId,
      usedCount: 0,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
      createdAt: input.timestamp,
      updatedAt: input.timestamp,
    }
    this.#invites.set(record.id, record)
    this.#inviteIdByTokenHash.set(input.tokenHash, record.id)
    return clone(record)
  }

  async findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | undefined> {
    const id = this.#inviteIdByTokenHash.get(tokenHash)
    const record = id ? this.#invites.get(id) : undefined
    return record ? clone(record) : undefined
  }

  async findInviteById(id: string): Promise<InviteRecord | undefined> {
    const record = this.#invites.get(id)
    return record ? clone(record) : undefined
  }

  async listActiveInvites(
    resourceType: CollaborationResourceType,
    resourceId: string,
  ): Promise<InviteRecord[]> {
    return [...this.#invites.values()]
      .filter(
        (invite) =>
          invite.resourceType === resourceType && invite.resourceId === resourceId && !invite.revokedAt,
      )
      .map(clone)
  }

  async revokeInvite(id: string, revokedAtIso: string): Promise<boolean> {
    const record = this.#invites.get(id)
    if (!record || record.revokedAt) {
      return false
    }
    this.#invites.set(id, { ...record, revokedAt: revokedAtIso, updatedAt: revokedAtIso })
    return true
  }

  async acceptInviteGrant(input: AcceptInviteGrantInput): Promise<boolean> {
    const record = this.#invites.get(input.inviteId)
    if (!record || record.revokedAt) {
      return false
    }
    if (
      record.resourceType !== input.resourceType ||
      record.resourceId !== input.resourceId ||
      record.role !== input.role
    ) {
      return false
    }
    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.parse(input.timestamp)) {
      return false
    }
    if (record.maxUses !== undefined && record.usedCount >= record.maxUses) {
      return false
    }
    this.#invites.set(input.inviteId, { ...record, usedCount: record.usedCount + 1, updatedAt: input.timestamp })
    await this.upsertCollaborator(input)
    return true
  }

  async listUsers(userIds: string[]): Promise<CollaborationUser[]> {
    const users: CollaborationUser[] = []
    for (const userId of userIds) {
      const user = await this.accounts.findUserById(userId)
      if (user) {
        users.push({
          userId: user.id,
          displayName: user.displayName ?? user.username ?? user.email ?? user.id,
          ...(user.email ? { email: user.email } : {}),
          ...(user.avatarUpdatedAt ? { avatarUpdatedAt: user.avatarUpdatedAt } : {}),
        })
      }
    }
    return users
  }

  #store(resourceType: CollaborationResourceType): GrantStore {
    return resourceType === 'workflow' ? this.#workflowGrants : this.#projectGrants
  }
}
