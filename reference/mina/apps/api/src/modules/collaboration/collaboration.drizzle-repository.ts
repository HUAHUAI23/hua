import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { MinaDbClient } from '../../db/client'
import {
  accounts,
  collaborationInvites,
  projectCollaborators,
  projectWorkflows,
  projects,
  users,
  workflowCollaborators,
  workflows,
} from '../../db/schema'
import { toIso } from '../workflows/repositories/workflow-mappers'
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
} from './collaboration.repository'

type InviteRow = typeof collaborationInvites.$inferSelect

const ownerAccount = alias(accounts, 'collab_owner_account')
const projectAccount = alias(accounts, 'collab_project_account')

const grantFromRow = (row: {
  userId: string
  role: 'viewer' | 'editor'
  invitedByUserId: string | null
  createdAt: Date
}): CollaboratorGrant => ({
  userId: row.userId,
  role: row.role,
  ...(row.invitedByUserId ? { invitedByUserId: row.invitedByUserId } : {}),
  createdAt: toIso(row.createdAt),
})

const inviteFromRow = (row: InviteRow): InviteRecord => ({
  id: row.id,
  resourceType: row.resourceType,
  resourceId: row.resourceId,
  accountId: row.accountId,
  role: row.role,
  createdByUserId: row.createdByUserId,
  usedCount: row.usedCount,
  ...(row.expiresAt ? { expiresAt: toIso(row.expiresAt) } : {}),
  ...(row.maxUses !== null ? { maxUses: row.maxUses } : {}),
  ...(row.revokedAt ? { revokedAt: toIso(row.revokedAt) } : {}),
  createdAt: toIso(row.createdAt),
  updatedAt: toIso(row.updatedAt),
})

export class DrizzleCollaborationRepository implements CollaborationRepository {
  constructor(private readonly db: MinaDbClient) {}

  async getWorkflowAccessFacts(userId: string, workflowId: string): Promise<WorkflowAccessFacts | undefined> {
    const [row] = await this.db
      .select({
        ownerAccountId: workflows.accountId,
        ownerUserId: ownerAccount.ownerUserId,
        directRole: workflowCollaborators.role,
        projectOwnerUserId: projectAccount.ownerUserId,
        projectDirectRole: projectCollaborators.role,
      })
      .from(workflows)
      .innerJoin(ownerAccount, eq(ownerAccount.id, workflows.accountId))
      .leftJoin(
        workflowCollaborators,
        and(eq(workflowCollaborators.workflowId, workflows.id), eq(workflowCollaborators.userId, userId)),
      )
      .leftJoin(projectWorkflows, eq(projectWorkflows.workflowId, workflows.id))
      .leftJoin(projects, and(eq(projects.id, projectWorkflows.projectId), isNull(projects.deletedAt)))
      .leftJoin(projectAccount, eq(projectAccount.id, projects.accountId))
      .leftJoin(
        projectCollaborators,
        and(eq(projectCollaborators.projectId, projects.id), eq(projectCollaborators.userId, userId)),
      )
      .where(and(eq(workflows.id, workflowId), isNull(workflows.deletedAt)))
      .limit(1)

    if (!row) {
      return undefined
    }
    return {
      ownerAccountId: row.ownerAccountId,
      ownerUserId: row.ownerUserId,
      ...(row.directRole ? { directRole: row.directRole } : {}),
      ...(row.projectOwnerUserId ? { projectOwnerUserId: row.projectOwnerUserId } : {}),
      ...(row.projectDirectRole ? { projectDirectRole: row.projectDirectRole } : {}),
    }
  }

  async getProjectAccessFacts(userId: string, projectId: string): Promise<ProjectAccessFacts | undefined> {
    const [row] = await this.db
      .select({
        ownerAccountId: projects.accountId,
        ownerUserId: ownerAccount.ownerUserId,
        directRole: projectCollaborators.role,
      })
      .from(projects)
      .innerJoin(ownerAccount, eq(ownerAccount.id, projects.accountId))
      .leftJoin(
        projectCollaborators,
        and(eq(projectCollaborators.projectId, projects.id), eq(projectCollaborators.userId, userId)),
      )
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1)

    if (!row) {
      return undefined
    }
    return {
      ownerAccountId: row.ownerAccountId,
      ownerUserId: row.ownerUserId,
      ...(row.directRole ? { directRole: row.directRole } : {}),
    }
  }

  async upsertCollaborator(input: UpsertCollaboratorInput): Promise<void> {
    const at = new Date(input.timestamp)
    if (input.resourceType === 'workflow') {
      await this.db
        .insert(workflowCollaborators)
        .values({
          workflowId: input.resourceId,
          userId: input.userId,
          role: input.role,
          invitedByUserId: input.invitedByUserId ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: [workflowCollaborators.workflowId, workflowCollaborators.userId],
          set: { role: input.role, updatedAt: at },
        })
      return
    }
    await this.db
      .insert(projectCollaborators)
      .values({
        projectId: input.resourceId,
        userId: input.userId,
        role: input.role,
        invitedByUserId: input.invitedByUserId ?? null,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: [projectCollaborators.projectId, projectCollaborators.userId],
        set: { role: input.role, updatedAt: at },
      })
  }

  async listCollaborators(
    resourceType: 'project' | 'workflow',
    resourceId: string,
  ): Promise<CollaboratorGrant[]> {
    if (resourceType === 'workflow') {
      const rows = await this.db
        .select()
        .from(workflowCollaborators)
        .where(eq(workflowCollaborators.workflowId, resourceId))
      return rows.map(grantFromRow)
    }
    const rows = await this.db
      .select()
      .from(projectCollaborators)
      .where(eq(projectCollaborators.projectId, resourceId))
    return rows.map(grantFromRow)
  }

  async listProjectGrantIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ projectId: projectCollaborators.projectId })
      .from(projectCollaborators)
      .innerJoin(projects, and(eq(projects.id, projectCollaborators.projectId), isNull(projects.deletedAt)))
      .where(eq(projectCollaborators.userId, userId))
    return rows.map((row) => row.projectId)
  }

  async listWorkflowGrantIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ workflowId: workflowCollaborators.workflowId })
      .from(workflowCollaborators)
      .innerJoin(workflows, and(eq(workflows.id, workflowCollaborators.workflowId), isNull(workflows.deletedAt)))
      .where(eq(workflowCollaborators.userId, userId))
    return rows.map((row) => row.workflowId)
  }

  async listResourcesWithCollaborators(input: {
    projectIds: string[]
    workflowIds: string[]
  }): Promise<{ projectIds: string[]; workflowIds: string[] }> {
    const [projectRows, workflowRows] = await Promise.all([
      input.projectIds.length === 0
        ? Promise.resolve([])
        : this.db
            .selectDistinct({ projectId: projectCollaborators.projectId })
            .from(projectCollaborators)
            .where(inArray(projectCollaborators.projectId, input.projectIds)),
      input.workflowIds.length === 0
        ? Promise.resolve([])
        : this.db
            .selectDistinct({ workflowId: workflowCollaborators.workflowId })
            .from(workflowCollaborators)
            .where(inArray(workflowCollaborators.workflowId, input.workflowIds)),
    ])
    return {
      projectIds: projectRows.map((row) => row.projectId),
      workflowIds: workflowRows.map((row) => row.workflowId),
    }
  }

  async listWorkflowIdsForProject(projectId: string): Promise<string[]> {
    const rows = await this.db
      .select({ workflowId: projectWorkflows.workflowId })
      .from(projectWorkflows)
      .innerJoin(workflows, and(eq(workflows.id, projectWorkflows.workflowId), isNull(workflows.deletedAt)))
      .where(eq(projectWorkflows.projectId, projectId))
    return rows.map((row) => row.workflowId)
  }

  async listInheritedProjectCollaborators(workflowId: string): Promise<CollaboratorGrant[]> {
    const rows = await this.db
      .select({
        userId: projectCollaborators.userId,
        role: projectCollaborators.role,
        invitedByUserId: projectCollaborators.invitedByUserId,
        createdAt: projectCollaborators.createdAt,
      })
      .from(projectWorkflows)
      .innerJoin(projects, and(eq(projects.id, projectWorkflows.projectId), isNull(projects.deletedAt)))
      .innerJoin(projectCollaborators, eq(projectCollaborators.projectId, projects.id))
      .where(eq(projectWorkflows.workflowId, workflowId))
    return rows.map(grantFromRow)
  }

  async findCollaborator(
    resourceType: 'project' | 'workflow',
    resourceId: string,
    userId: string,
  ): Promise<CollaboratorGrant | undefined> {
    if (resourceType === 'workflow') {
      const [row] = await this.db
        .select()
        .from(workflowCollaborators)
        .where(and(eq(workflowCollaborators.workflowId, resourceId), eq(workflowCollaborators.userId, userId)))
        .limit(1)
      return row ? grantFromRow(row) : undefined
    }
    const [row] = await this.db
      .select()
      .from(projectCollaborators)
      .where(and(eq(projectCollaborators.projectId, resourceId), eq(projectCollaborators.userId, userId)))
      .limit(1)
    return row ? grantFromRow(row) : undefined
  }

  async removeCollaborator(
    resourceType: 'project' | 'workflow',
    resourceId: string,
    userId: string,
  ): Promise<boolean> {
    if (resourceType === 'workflow') {
      const [row] = await this.db
        .delete(workflowCollaborators)
        .where(and(eq(workflowCollaborators.workflowId, resourceId), eq(workflowCollaborators.userId, userId)))
        .returning({ userId: workflowCollaborators.userId })
      return row !== undefined
    }
    const [row] = await this.db
      .delete(projectCollaborators)
      .where(and(eq(projectCollaborators.projectId, resourceId), eq(projectCollaborators.userId, userId)))
      .returning({ userId: projectCollaborators.userId })
    return row !== undefined
  }

  async createInvite(input: CreateInviteRecordInput): Promise<InviteRecord> {
    const at = new Date(input.timestamp)
    const [row] = await this.db
      .insert(collaborationInvites)
      .values({
        id: input.id,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        accountId: input.accountId,
        role: input.role,
        tokenHash: input.tokenHash,
        createdByUserId: input.createdByUserId,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        maxUses: input.maxUses ?? null,
        usedCount: 0,
        revokedAt: null,
        createdAt: at,
        updatedAt: at,
      })
      .returning()
    if (!row) {
      throw new Error('Collaboration invite was not persisted.')
    }
    return inviteFromRow(row)
  }

  async findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | undefined> {
    const [row] = await this.db
      .select()
      .from(collaborationInvites)
      .where(eq(collaborationInvites.tokenHash, tokenHash))
      .limit(1)
    return row ? inviteFromRow(row) : undefined
  }

  async findInviteById(id: string): Promise<InviteRecord | undefined> {
    const [row] = await this.db.select().from(collaborationInvites).where(eq(collaborationInvites.id, id)).limit(1)
    return row ? inviteFromRow(row) : undefined
  }

  async listActiveInvites(
    resourceType: 'project' | 'workflow',
    resourceId: string,
  ): Promise<InviteRecord[]> {
    const rows = await this.db
      .select()
      .from(collaborationInvites)
      .where(
        and(
          eq(collaborationInvites.resourceType, resourceType),
          eq(collaborationInvites.resourceId, resourceId),
          isNull(collaborationInvites.revokedAt),
        ),
      )
      .orderBy(collaborationInvites.createdAt)
    return rows.map(inviteFromRow)
  }

  async revokeInvite(id: string, revokedAtIso: string): Promise<boolean> {
    const [row] = await this.db
      .update(collaborationInvites)
      .set({ revokedAt: new Date(revokedAtIso), updatedAt: new Date(revokedAtIso) })
      .where(and(eq(collaborationInvites.id, id), isNull(collaborationInvites.revokedAt)))
      .returning({ id: collaborationInvites.id })
    return row !== undefined
  }

  async acceptInviteGrant(input: AcceptInviteGrantInput): Promise<boolean> {
    const at = new Date(input.timestamp)
    return this.db.transaction(async (tx) => {
      const [invite] = await tx
        .select({ id: collaborationInvites.id })
        .from(collaborationInvites)
        .where(
          and(
            eq(collaborationInvites.id, input.inviteId),
            eq(collaborationInvites.resourceType, input.resourceType),
            eq(collaborationInvites.resourceId, input.resourceId),
            eq(collaborationInvites.role, input.role),
            isNull(collaborationInvites.revokedAt),
            or(isNull(collaborationInvites.expiresAt), gt(collaborationInvites.expiresAt, at)),
            or(isNull(collaborationInvites.maxUses), lt(collaborationInvites.usedCount, collaborationInvites.maxUses)),
          ),
        )
        .limit(1)
        .for('update')
      if (!invite) {
        return false
      }

      await tx
        .update(collaborationInvites)
        .set({ usedCount: sql`${collaborationInvites.usedCount} + 1`, updatedAt: at })
        .where(eq(collaborationInvites.id, input.inviteId))

      if (input.resourceType === 'workflow') {
        await tx
          .insert(workflowCollaborators)
          .values({
            workflowId: input.resourceId,
            userId: input.userId,
            role: input.role,
            invitedByUserId: input.invitedByUserId ?? null,
            createdAt: at,
            updatedAt: at,
          })
          .onConflictDoUpdate({
            target: [workflowCollaborators.workflowId, workflowCollaborators.userId],
            set: { role: input.role, updatedAt: at },
          })
        return true
      }

      await tx
        .insert(projectCollaborators)
        .values({
          projectId: input.resourceId,
          userId: input.userId,
          role: input.role,
          invitedByUserId: input.invitedByUserId ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: [projectCollaborators.projectId, projectCollaborators.userId],
          set: { role: input.role, updatedAt: at },
        })
      return true
    })
  }

  async listUsers(userIds: string[]): Promise<CollaborationUser[]> {
    if (userIds.length === 0) {
      return []
    }
    const rows = await this.db
      .select({
        id: users.id,
        displayName: users.displayName,
        username: users.username,
        email: users.email,
        avatarUpdatedAt: users.avatarUpdatedAt,
      })
      .from(users)
      .where(inArray(users.id, userIds))
    return rows.map((row) => ({
      userId: row.id,
      displayName: row.displayName ?? row.username ?? row.email ?? row.id,
      ...(row.email ? { email: row.email } : {}),
      ...(row.avatarUpdatedAt ? { avatarUpdatedAt: row.avatarUpdatedAt.toISOString() } : {}),
    }))
  }
}
