import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../chain-module'

/**
 * The single asset boundary a canvas resolves to. A canvas inside a
 * project shares the project's assets with every other canvas in that
 * project; a standalone canvas owns its own asset set. Joining or
 * leaving a project switches the scope at resolution time — nothing
 * is copied or merged implicitly.
 */
export type AssetScope =
  | { id: string; type: 'project' }
  | { id: string; type: 'workflow' }

export const resolveAssetScope = async (
  deps: Pick<ChainRuntimeDeps, 'projectRepository'>,
  input: Pick<GenerateAssistantMessageInput, 'accountId' | 'thread'>,
): Promise<AssetScope | undefined> => {
  // Project-level threads (series script stage) resolve directly.
  const projectId = input.thread?.projectId
  if (projectId) {
    return { id: projectId, type: 'project' }
  }
  const workflowId = input.thread?.workflowId
  if (!workflowId) {
    return undefined
  }
  const membership = await deps.projectRepository.findWorkflowMembership(input.accountId, workflowId)
  return membership
    ? { id: membership.projectId, type: 'project' }
    : { id: workflowId, type: 'workflow' }
}

/** Project id when (and only when) the scope is a project. */
export const scopeProjectId = (scope: AssetScope | undefined): string | undefined =>
  scope?.type === 'project' ? scope.id : undefined
