import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

export interface EpisodeWorkflowReader {
  listEpisodeWorkflowIds(accountId: string, workflowIds: string[]): Promise<string[]>
}

/** Only pass workflows already authorized for the viewer. Shared resources use their owner's account. */
export async function withoutEpisodeWorkflows<T extends WorkflowSummary>(
  workflows: T[],
  episodes?: EpisodeWorkflowReader,
): Promise<T[]> {
  // Provisioned episode canvases are hidden even before the episode transaction commits.
  const candidates = workflows.filter(workflow => !workflow.id.startsWith('workflow_episode_'))
  if (!episodes || !candidates.length) return candidates
  const byOwner = new Map<string, string[]>()
  for (const workflow of candidates) {
    const ids = byOwner.get(workflow.accountId) ?? []
    ids.push(workflow.id)
    byOwner.set(workflow.accountId, ids)
  }
  const hidden = new Set((await Promise.all([...byOwner].map(([accountId, ids]) =>
    episodes.listEpisodeWorkflowIds(accountId, ids)))).flat())
  return candidates.filter(workflow => !hidden.has(workflow.id))
}
