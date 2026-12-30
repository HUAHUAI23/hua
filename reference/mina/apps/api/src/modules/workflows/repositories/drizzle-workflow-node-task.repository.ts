import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../../db/client'
import { tasks, workflowRunNodeStates, workflowRunNodeTasks, workflowRuns, workflowRunNodes, storyAssetImageSyncJobs } from '../../../db/schema'
import { taskFromRow } from '../../tasks/tasks.drizzle-repository'
import type {
  ListWorkflowNodeTaskLinksInput,
  ListWorkflowNodeTaskLinksResult,
  WorkflowNodeRuntimeRow,
  WorkflowNodeTaskLink,
  WorkflowNodeTaskRepository,
  WorkflowNodeTaskRuntimeLink,
} from './workflow-node-task.repository'

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** The run's node state holds the digest of the inputs the task ran with. */
const linkState = and(
  eq(workflowRunNodeStates.workflowRunId, workflowRunNodeTasks.workflowRunId),
  eq(workflowRunNodeStates.nodeId, workflowRunNodeTasks.nodeId),
)
const cursorSeparator = '|'

const cursorFromLinkRow = (row: Pick<typeof workflowRunNodeTasks.$inferSelect, 'createdAt' | 'id'>): string =>
  `${row.createdAt.toISOString()}${cursorSeparator}${row.id}`

const parseCursor = (cursor: string): { createdAt: Date; id?: string } | undefined => {
  const [createdAtValue, ...idParts] = cursor.split(cursorSeparator)
  if (!createdAtValue) {
    return undefined
  }
  const createdAt = new Date(createdAtValue)
  if (!Number.isFinite(createdAt.getTime())) {
    return undefined
  }
  const id = idParts.join(cursorSeparator)
  return id ? { createdAt, id } : { createdAt }
}

export class DrizzleWorkflowNodeTaskRepository implements WorkflowNodeTaskRepository {
  constructor(private readonly db: MinaDbClient) {}

  async findTaskRuntimeLink(taskId: string): Promise<WorkflowNodeTaskRuntimeLink | undefined> {
    const [row] = await this.db
      .select({
        accountId: workflowRuns.accountId,
        inputDigest: workflowRunNodeStates.inputDigest,
        nodeId: workflowRunNodeTasks.nodeId,
        taskId: workflowRunNodeTasks.taskId,
        workflowId: workflowRunNodeTasks.workflowId,
        workflowRunId: workflowRunNodeTasks.workflowRunId,
        workflowVersion: workflowRuns.workflowVersion,
      })
      .from(workflowRunNodeTasks)
      .innerJoin(workflowRuns, eq(workflowRunNodeTasks.workflowRunId, workflowRuns.id))
      .leftJoin(workflowRunNodeStates, linkState)
      .where(eq(workflowRunNodeTasks.taskId, taskId))
      .limit(1)
    return row
      ? {
        accountId: row.accountId,
        ...(row.inputDigest ? { inputDigest: row.inputDigest } : {}),
        nodeId: row.nodeId,
        taskId: row.taskId,
        workflowId: row.workflowId,
        workflowRunId: row.workflowRunId,
        workflowVersion: row.workflowVersion,
      }
      : undefined
  }

  async recordReusedTask(link: WorkflowNodeTaskLink): Promise<boolean> {
    return this.db.transaction(async tx => {
      const [current] = await tx.select().from(storyAssetImageSyncJobs).where(and(
        eq(storyAssetImageSyncJobs.runId, link.workflowRunId), eq(storyAssetImageSyncJobs.nodeId, link.nodeId))).limit(1)
      if (!current) return true
      // Source provenance belongs to the immutable original execution, not to expiring sync jobs.
      const [source] = await tx.select({ data: workflowRunNodes.data }).from(workflowRunNodeTasks)
        .innerJoin(workflowRuns, eq(workflowRuns.id, workflowRunNodeTasks.workflowRunId))
        .innerJoin(workflowRunNodes, and(eq(workflowRunNodes.workflowRunId, workflowRunNodeTasks.workflowRunId),
          eq(workflowRunNodes.nodeId, workflowRunNodeTasks.nodeId)))
        .where(and(eq(workflowRunNodeTasks.taskId, link.taskId), eq(workflowRuns.accountId, current.accountId))).limit(1)
      const binding = source?.data.nodeType === 'image_generation' ? source.data.config.assetBinding : undefined
      if (!binding || binding.storyAssetId !== current.assetId || binding.variantId !== current.variantId
        || current.candidate || binding.request?.resultPolicy === 'candidate'
        || (binding.isPrimary !== false) !== current.isPrimary || (binding.replacePrimary === true) !== current.replacePrimary
        || binding.profile?.renderKey !== current.renderKey
        || binding.profile?.sourceRevision !== current.profile?.sourceRevision
        || binding.profile?.styleRevision !== current.profile?.styleRevision) return false
      await tx.update(storyAssetImageSyncJobs).set({ taskId: link.taskId, status: 'skipped', reason: 'reused', updatedAt: new Date() })
        .where(eq(storyAssetImageSyncJobs.id, current.id))
      return true
    })
  }

  async linkNodeTask(link: WorkflowNodeTaskLink): Promise<void> {
    await this.db.insert(workflowRunNodeTasks).values({
      id: createId('workflow_run_node_task'), ...link,
    }).onConflictDoNothing({ target: [workflowRunNodeTasks.workflowRunId, workflowRunNodeTasks.nodeId] })
  }

  async listLatestNodeTasks(workflowId: string, tx?: import('../../../db/client').MinaDbTransaction): Promise<WorkflowNodeRuntimeRow[]> {
    const executor = tx ?? this.db
    const rows = await executor
      .selectDistinctOn([workflowRunNodeTasks.nodeId], {
        nodeId: workflowRunNodeTasks.nodeId,
        taskId: workflowRunNodeTasks.taskId,
        inputDigest: workflowRunNodeStates.inputDigest,
        taskCreatedAt: tasks.createdAt,
        status: tasks.status,
        taskUpdatedAt: tasks.updatedAt,
      })
      .from(workflowRunNodeTasks)
      .innerJoin(tasks, eq(workflowRunNodeTasks.taskId, tasks.id))
      .leftJoin(workflowRunNodeStates, linkState)
      .where(eq(workflowRunNodeTasks.workflowId, workflowId))
      .orderBy(asc(workflowRunNodeTasks.nodeId), desc(workflowRunNodeTasks.createdAt), desc(workflowRunNodeTasks.id))
    // Only nodes whose latest task did not succeed are looked up again, for the latest that did.
    const unsettled = rows.filter(row => row.status !== 'succeeded').map(row => row.nodeId)
    const succeeded = unsettled.length ? new Map((await executor
      .selectDistinctOn([workflowRunNodeTasks.nodeId], { nodeId: workflowRunNodeTasks.nodeId, taskId: workflowRunNodeTasks.taskId })
      .from(workflowRunNodeTasks)
      .innerJoin(tasks, eq(workflowRunNodeTasks.taskId, tasks.id))
      .where(and(eq(workflowRunNodeTasks.workflowId, workflowId), inArray(workflowRunNodeTasks.nodeId, unsettled), eq(tasks.status, 'succeeded')))
      .orderBy(asc(workflowRunNodeTasks.nodeId), desc(workflowRunNodeTasks.createdAt), desc(workflowRunNodeTasks.id)))
      .map(row => [row.nodeId, row.taskId])) : new Map<string, string>()
    return rows.map((row) => ({
      ...(row.inputDigest ? { inputDigest: row.inputDigest } : {}),
      ...(succeeded.has(row.nodeId) ? { latestSucceededTaskId: succeeded.get(row.nodeId)! } : {}),
      latestTaskCreatedAt: row.taskCreatedAt.toISOString(),
      latestTaskId: row.taskId,
      nodeId: row.nodeId,
      status: row.status,
      statusUpdatedAt: row.taskUpdatedAt.toISOString(),
    }))
  }

  async listLatestNodeTaskOutputs(workflowId: string) {
    const rows = await this.db
      .selectDistinctOn([workflowRunNodeTasks.nodeId], {
        nodeId: workflowRunNodeTasks.nodeId,
        task: tasks,
      })
      .from(workflowRunNodeTasks)
      .innerJoin(tasks, eq(workflowRunNodeTasks.taskId, tasks.id))
      .where(eq(workflowRunNodeTasks.workflowId, workflowId))
      .orderBy(asc(workflowRunNodeTasks.nodeId), desc(workflowRunNodeTasks.createdAt), desc(workflowRunNodeTasks.id))
    return rows.map((row) => ({ nodeId: row.nodeId, task: taskFromRow(row.task) }))
  }

  async listNodeTaskCounts(workflowId: string) {
    const rows = await this.db
      .select({ nodeId: workflowRunNodeTasks.nodeId, count: sql<number>`count(*)::int` })
      .from(workflowRunNodeTasks)
      .where(eq(workflowRunNodeTasks.workflowId, workflowId))
      .groupBy(workflowRunNodeTasks.nodeId)
    return rows
  }

  async listNodeTaskLinks(input: ListWorkflowNodeTaskLinksInput): Promise<ListWorkflowNodeTaskLinksResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const predicates = [
      eq(workflowRunNodeTasks.workflowId, input.workflowId),
      eq(workflowRunNodeTasks.nodeId, input.nodeId),
      ...(cursor
        ? [
            cursor.id
              ? or(
                  lt(workflowRunNodeTasks.createdAt, cursor.createdAt),
                  and(eq(workflowRunNodeTasks.createdAt, cursor.createdAt), lt(workflowRunNodeTasks.id, cursor.id)),
                )
              : lt(workflowRunNodeTasks.createdAt, cursor.createdAt),
          ]
        : []),
    ]
    const rows = await this.db
      .select({
        nodeId: workflowRunNodeTasks.nodeId,
        linkCreatedAt: workflowRunNodeTasks.createdAt,
        linkId: workflowRunNodeTasks.id,
        taskId: workflowRunNodeTasks.taskId,
        workflowId: workflowRunNodeTasks.workflowId,
        workflowRunId: workflowRunNodeTasks.workflowRunId,
        inputDigest: workflowRunNodeStates.inputDigest,
        task: tasks,
      })
      .from(workflowRunNodeTasks)
      .innerJoin(tasks, eq(workflowRunNodeTasks.taskId, tasks.id))
      .leftJoin(workflowRunNodeStates, linkState)
      .where(and(...predicates))
      .orderBy(desc(workflowRunNodeTasks.createdAt), desc(workflowRunNodeTasks.id))
      .limit(input.limit + 1)
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map((row) => ({
        ...(row.inputDigest ? { inputDigest: row.inputDigest } : {}),
        link: {
          nodeId: row.nodeId,
          taskId: row.taskId,
          workflowId: row.workflowId,
          workflowRunId: row.workflowRunId,
        },
        task: taskFromRow(row.task),
      })),
      ...(rows.length > input.limit && last
        ? { nextCursor: cursorFromLinkRow({ createdAt: last.linkCreatedAt, id: last.linkId }) }
        : {}),
    }
  }

  async listTaskRuntimeLinks(taskIds: readonly string[]): Promise<WorkflowNodeTaskRuntimeLink[]> {
    if (taskIds.length === 0) {
      return []
    }
    const rows = await this.db
      .select({
        accountId: workflowRuns.accountId,
        inputDigest: workflowRunNodeStates.inputDigest,
        nodeId: workflowRunNodeTasks.nodeId,
        taskId: workflowRunNodeTasks.taskId,
        workflowId: workflowRunNodeTasks.workflowId,
        workflowRunId: workflowRunNodeTasks.workflowRunId,
        workflowVersion: workflowRuns.workflowVersion,
      })
      .from(workflowRunNodeTasks)
      .innerJoin(workflowRuns, eq(workflowRunNodeTasks.workflowRunId, workflowRuns.id))
      .leftJoin(workflowRunNodeStates, linkState)
      .where(inArray(workflowRunNodeTasks.taskId, [...new Set(taskIds)]))
    return rows.map((row) => ({
      accountId: row.accountId,
      ...(row.inputDigest ? { inputDigest: row.inputDigest } : {}),
      nodeId: row.nodeId,
      taskId: row.taskId,
      workflowId: row.workflowId,
      workflowRunId: row.workflowRunId,
      workflowVersion: row.workflowVersion,
    }))
  }
}
