
import type { Task } from '@mina/contracts/modules/tasks'

import type { TaskRepository } from '../../../modules/tasks/tasks.repository'
import type { WorkflowRunRepository } from '../../../modules/workflows/repositories/workflow-run.repository'
import type {
  ListWorkflowNodeTaskLinksInput,
  ListWorkflowNodeTaskLinksResult,
  WorkflowNodeRuntimeRow,
  WorkflowNodeTaskLink,
  WorkflowNodeTaskRepository,
  WorkflowNodeTaskRuntimeLink,
} from '../../../modules/workflows/repositories/workflow-node-task.repository'

type StoredWorkflowNodeTaskLink = WorkflowNodeTaskLink & { createdAt: string; id: string }

export class FakeWorkflowNodeTaskRepository implements WorkflowNodeTaskRepository {
  readonly #links: StoredWorkflowNodeTaskLink[] = []

  constructor(
    private readonly workflowRunRepository: WorkflowRunRepository,
    private readonly taskRepository: TaskRepository,
  ) {}

  async findTaskRuntimeLink(taskId: string): Promise<WorkflowNodeTaskRuntimeLink | undefined> {
    return (await this.listTaskRuntimeLinks([taskId])).at(0)
  }

  async recordReusedTask(_link: WorkflowNodeTaskLink): Promise<boolean> { return true }

  async linkNodeTask(link: WorkflowNodeTaskLink): Promise<void> {
    if (this.#links.some((item) => item.workflowRunId === link.workflowRunId && item.nodeId === link.nodeId)) {
      return
    }
    this.#links.push({
      ...link,
      createdAt: new Date().toISOString(),
      id: `workflow_run_node_task_${this.#links.length + 1}`,
    })
  }

  async listLatestNodeTasks(workflowId: string): Promise<WorkflowNodeRuntimeRow[]> {
    const runs = (await this.workflowRunRepository.listRuns({ workflowId })).items
    const runIds = new Set(runs.map((run) => run.id))
    const latestByNode = new Map<string, WorkflowNodeRuntimeRow>()
    const hydratedLinks = (
      await Promise.all(
        this.#links
          .filter((candidate) => runIds.has(candidate.workflowRunId))
          .map(async (link) => ({ link, task: await this.taskRepository.findById(link.taskId) })),
      )
    )
      .filter((item): item is { link: StoredWorkflowNodeTaskLink; task: Task } => Boolean(item.task))
      .sort((left, right) =>
        right.link.createdAt.localeCompare(left.link.createdAt) || right.link.id.localeCompare(left.link.id),
      )
    const runById = new Map(runs.map((run) => [run.id, run]))
    for (const { link, task } of hydratedLinks) {
      if (!latestByNode.has(link.nodeId)) {
        const inputDigest = runById.get(link.workflowRunId)?.nodeStates[link.nodeId]?.inputDigest
        latestByNode.set(link.nodeId, {
          ...(inputDigest ? { inputDigest } : {}),
          latestTaskCreatedAt: task.createdAt,
          latestTaskId: link.taskId,
          nodeId: link.nodeId,
          status: task.status,
          statusUpdatedAt: task.updatedAt,
        })
      }
    }
    for (const row of latestByNode.values()) {
      if (row.status === 'succeeded') continue
      const succeeded = hydratedLinks.find(({ link, task }) => link.nodeId === row.nodeId && task.status === 'succeeded')
      if (succeeded) row.latestSucceededTaskId = succeeded.link.taskId
    }
    return [...latestByNode.values()]
  }

  async listLatestNodeTaskOutputs(workflowId: string) {
    const latest = await this.listLatestNodeTasks(workflowId)
    const rows = await Promise.all(latest.map(async ({ nodeId, latestTaskId }) => ({
      nodeId,
      task: await this.taskRepository.findById(latestTaskId),
    })))
    return rows.filter((row): row is { nodeId: string; task: Task } => Boolean(row.task))
  }

  async listNodeTaskCounts(workflowId: string) {
    const counts = new Map<string, number>()
    for (const link of this.#links) {
      if (link.workflowId === workflowId) counts.set(link.nodeId, (counts.get(link.nodeId) ?? 0) + 1)
    }
    return [...counts].map(([nodeId, count]) => ({ nodeId, count }))
  }

  async listNodeTaskLinks(input: ListWorkflowNodeTaskLinksInput): Promise<ListWorkflowNodeTaskLinksResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const rows = (
      await Promise.all(
        this.#links
          .filter((link) => link.nodeId === input.nodeId && link.workflowId === input.workflowId)
          .filter((link) => {
            if (!cursor) {
              return true
            }
            return link.createdAt < cursor.createdAt || (link.createdAt === cursor.createdAt && link.id < cursor.id)
          })
          .map(async (link) => ({ link, task: await this.taskRepository.findById(link.taskId) })),
      )
    )
      .filter((item): item is { link: StoredWorkflowNodeTaskLink; task: Task } => Boolean(item.task))
      .sort((left, right) => right.link.createdAt.localeCompare(left.link.createdAt) || right.link.id.localeCompare(left.link.id))
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    const runById = new Map((await this.workflowRunRepository.listRuns()).items.map((run) => [run.id, run]))
    return {
      items: page.map(({ link, task }) => {
        const inputDigest = runById.get(link.workflowRunId)?.nodeStates[link.nodeId]?.inputDigest
        return {
          ...(inputDigest ? { inputDigest } : {}),
          link: {
            nodeId: link.nodeId,
            taskId: link.taskId,
            workflowId: link.workflowId,
            workflowRunId: link.workflowRunId,
          },
          task,
        }
      }),
      ...(rows.length > input.limit && last ? { nextCursor: cursorFromLink(last.link) } : {}),
    }
  }

  async listTaskRuntimeLinks(taskIds: readonly string[]): Promise<WorkflowNodeTaskRuntimeLink[]> {
    const taskIdSet = new Set(taskIds)
    const links = this.#links.filter((link) => taskIdSet.has(link.taskId))
    const runs = (await this.workflowRunRepository.listRuns()).items
    const runById = new Map(runs.map((run) => [run.id, run]))
    const result: WorkflowNodeTaskRuntimeLink[] = []
    for (const link of links) {
      const run = runById.get(link.workflowRunId)
      if (!run) {
        continue
      }
      const inputDigest = run.nodeStates[link.nodeId]?.inputDigest
      result.push({
        accountId: run.accountId,
        ...(inputDigest ? { inputDigest } : {}),
        nodeId: link.nodeId,
        taskId: link.taskId,
        workflowId: run.workflowId,
        workflowRunId: run.id,
        workflowVersion: run.workflowVersion,
      })
    }
    return result
  }

  listLinksForTest(): WorkflowNodeTaskLink[] {
    return this.#links.map((link) => ({
      nodeId: link.nodeId,
      taskId: link.taskId,
      workflowId: link.workflowId,
      workflowRunId: link.workflowRunId,
    }))
  }
}

const cursorSeparator = '|'

const cursorFromLink = (link: { createdAt: string; id: string }): string =>
  `${link.createdAt}${cursorSeparator}${link.id}`

const parseCursor = (cursor: string): { createdAt: string; id: string } | undefined => {
  const [createdAt, ...idParts] = cursor.split(cursorSeparator)
  if (!createdAt || Number.isNaN(Date.parse(createdAt))) {
    return undefined
  }
  return {
    createdAt,
    id: idParts.join(cursorSeparator),
  }
}
