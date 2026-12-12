import {
  COLLABORATION_ROLE_RANK,
  hasCollaborationRole,
  type CollaborationRole,
} from '@mina/contracts/modules/collaboration'

import { HttpError } from '../../lib/http/http-error'
import type {
  CollaborationRepository,
  ProjectAccessFacts,
  WorkflowAccessFacts,
} from './collaboration.repository'

export type AccessSource = 'owner' | 'workflow' | 'project'

export interface AccessGrant {
  role: CollaborationRole
  ownerAccountId: string
  ownerUserId: string
  source: AccessSource
}

/**
 * The single choke point for project/canvas authorization. Identity comes from
 * the acting `userId`; data and billing use the returned `ownerAccountId`.
 *
 * "No access" surfaces as 404 (matching the historical account-scoped behavior
 * and avoiding private-resource enumeration). "Authenticated but role too low"
 * surfaces as 403 via the `require*Role` guards.
 */
export interface AccessAuthorizer {
  resolveWorkflowAccess(userId: string, workflowId: string): Promise<AccessGrant>
  resolveProjectAccess(userId: string, projectId: string): Promise<AccessGrant>
  requireWorkflowRole(userId: string, workflowId: string, min: CollaborationRole): Promise<AccessGrant>
  requireProjectRole(userId: string, projectId: string, min: CollaborationRole): Promise<AccessGrant>
}

const workflowNotFound = (): HttpError =>
  new HttpError(404, 'WORKFLOW_NOT_FOUND', {
    fallbackMessage: 'Workflow not found.',
    messageKey: 'api_error_workflow_not_found',
  })

const projectNotFound = (): HttpError =>
  new HttpError(404, 'PROJECT_NOT_FOUND', {
    fallbackMessage: 'Project not found.',
    messageKey: 'api_error_project_not_found',
  })

const roleRequired = (required: CollaborationRole): HttpError =>
  new HttpError(403, 'COLLABORATION_ROLE_REQUIRED', {
    fallbackMessage: `This action requires the ${required} role.`,
    messageKey: 'api_error_collaboration_role_required',
    params: { required },
  })

export class CollaborationAccessAuthorizer implements AccessAuthorizer {
  constructor(private readonly repository: CollaborationRepository) {}

  async resolveWorkflowAccess(userId: string, workflowId: string): Promise<AccessGrant> {
    const facts = await this.repository.getWorkflowAccessFacts(userId, workflowId)
    if (!facts) {
      throw workflowNotFound()
    }
    const grant = grantFromWorkflowFacts(userId, facts)
    if (!grant) {
      throw workflowNotFound()
    }
    return grant
  }

  async resolveProjectAccess(userId: string, projectId: string): Promise<AccessGrant> {
    const facts = await this.repository.getProjectAccessFacts(userId, projectId)
    if (!facts) {
      throw projectNotFound()
    }
    const grant = grantFromProjectFacts(userId, facts)
    if (!grant) {
      throw projectNotFound()
    }
    return grant
  }

  async requireWorkflowRole(
    userId: string,
    workflowId: string,
    min: CollaborationRole,
  ): Promise<AccessGrant> {
    const grant = await this.resolveWorkflowAccess(userId, workflowId)
    if (!hasCollaborationRole(grant.role, min)) {
      throw roleRequired(min)
    }
    return grant
  }

  async requireProjectRole(
    userId: string,
    projectId: string,
    min: CollaborationRole,
  ): Promise<AccessGrant> {
    const grant = await this.resolveProjectAccess(userId, projectId)
    if (!hasCollaborationRole(grant.role, min)) {
      throw roleRequired(min)
    }
    return grant
  }

}

/**
 * Pure role resolution from access facts. Exported for direct unit testing of
 * the owner / direct / inherited / max-role matrix without a repository.
 */
type RoleCandidate = { role: CollaborationRole; source: AccessSource }

const strongest = (candidates: RoleCandidate[]): RoleCandidate | undefined =>
  candidates.reduce<RoleCandidate | undefined>(
    (best, candidate) =>
      !best || COLLABORATION_ROLE_RANK[candidate.role] > COLLABORATION_ROLE_RANK[best.role]
        ? candidate
        : best,
    undefined,
  )

export const grantFromWorkflowFacts = (
  userId: string,
  facts: WorkflowAccessFacts,
): AccessGrant | undefined => {
  const candidates: RoleCandidate[] = []
  if (facts.ownerUserId === userId) {
    candidates.push({ role: 'owner', source: 'owner' })
  }
  if (facts.directRole) {
    candidates.push({ role: facts.directRole, source: 'workflow' })
  }
  if (facts.projectOwnerUserId === userId) {
    candidates.push({ role: 'owner', source: 'project' })
  }
  if (facts.projectDirectRole) {
    candidates.push({ role: facts.projectDirectRole, source: 'project' })
  }
  const best = strongest(candidates)
  return best
    ? {
        role: best.role,
        ownerAccountId: facts.ownerAccountId,
        ownerUserId: facts.ownerUserId,
        source: best.source,
      }
    : undefined
}

export const grantFromProjectFacts = (
  userId: string,
  facts: ProjectAccessFacts,
): AccessGrant | undefined => {
  const base = { ownerAccountId: facts.ownerAccountId, ownerUserId: facts.ownerUserId }
  if (facts.ownerUserId === userId) {
    return { role: 'owner', source: 'owner', ...base }
  }
  if (facts.directRole) {
    return { role: facts.directRole, source: 'project', ...base }
  }
  return undefined
}
