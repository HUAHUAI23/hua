import type { AssetScope } from '@mina/contracts/modules/story-assets'

import type { ProjectRepository } from '../projects/projects.repository'

/**
 * The canvases a scope-level change has to reach. Live workflow events are addressed by workflow,
 * but story assets and style profiles belong to a project, so one change fans out to every canvas
 * in it. Shared by the publishers of both so they cannot drift on what "the same project" means.
 */
export const workflowIdsForAssetScope = async (
  projects: ProjectRepository,
  accountId: string,
  scope: AssetScope,
): Promise<string[]> => {
  if (scope.type === 'workflow') {
    return [scope.id]
  }
  const project = await projects.findById(accountId, scope.id)
  if (!project) {
    return []
  }
  return [...new Set(project.workflows.map((workflow) => workflow.id))]
}
