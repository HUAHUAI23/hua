import { and, eq, isNull, or } from 'drizzle-orm'
import type { MinaDbTransaction } from '../../db/client'
import { episodes, generationProfiles, projects, projectWorkflows, workflows } from '../../db/schema'
import type { ProductionWorkspace } from '../../modules/agent-capabilities/video-studio/ports'
import { ExecutionRefusal } from '../../modules/agent-kernel/public/execution'

/** T2 revalidates membership and the effective project/canvas override. Locking both
 * layer parents also covers a concurrent first INSERT when no override row exists yet. */
export const guardProductionAdmission = async (tx: MinaDbTransaction, accountId: string,
  workspace: ProductionWorkspace, realPersonMode: boolean) => {
  const { projectId, workflowId, episodeId } = workspace
  const [scope] = await tx.select({ id: episodes.id }).from(episodes)
    .innerJoin(projects, eq(episodes.projectId, projects.id))
    .innerJoin(workflows, eq(episodes.workflowId, workflows.id))
    .innerJoin(projectWorkflows, and(eq(projectWorkflows.projectId, projects.id), eq(projectWorkflows.workflowId, workflows.id)))
    .where(and(eq(episodes.id, episodeId), eq(episodes.accountId, accountId), isNull(episodes.deletedAt),
      eq(projects.id, projectId), eq(projects.accountId, accountId), isNull(projects.deletedAt),
      eq(workflows.id, workflowId), eq(workflows.accountId, accountId), isNull(workflows.deletedAt))).for('update')
  if (!scope) throw new ExecutionRefusal('plan_changed', 'The selected episode or canvas is no longer in this workspace.')
  const layers = await tx.select({ project: generationProfiles.projectId, workflow: generationProfiles.workflowId,
    mode: generationProfiles.realPersonMode }).from(generationProfiles)
    .where(and(eq(generationProfiles.accountId, accountId),
      or(eq(generationProfiles.projectId, projectId), eq(generationProfiles.workflowId, workflowId))))
    .orderBy(generationProfiles.id).for('share')
  const mode = layers.find(layer => layer.workflow === workflowId)?.mode
    ?? layers.find(layer => layer.project === projectId)?.mode ?? false
  if (mode !== realPersonMode) throw new ExecutionRefusal('plan_changed', 'Real-person mode changed. Review a new quote.')
}
