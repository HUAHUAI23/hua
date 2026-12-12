import type {
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskFacetBucket,
  AdminTaskListItem,
  AdminTaskListQuery,
  AdminTaskOwner,
  AdminTaskPreview,
} from '@mina/contracts/modules/admin'
import type { BillingTransaction } from '@mina/contracts/modules/billing'
import type { Task, TaskResource } from '@mina/contracts/modules/tasks'

import type {
  AdminTaskListResult,
  AdminTaskRecord,
  AdminTasksRepository,
} from '../../../modules/admin/admin-tasks.repository'
import { getTaskExecutionBinding } from '../../../modules/tasks/execution-binding'
import type { FakeAccountsRepository } from '../accounts/fake-accounts.repository'
import type { FakeBillingRepository } from '../billing/fake-billing.repository'
import type { FakeTaskRepository } from '../tasks/fake-task.repository'
import { clone } from '../shared/clone'

const FACET_LIMIT = 12
const PROMPT_PREVIEW_LENGTH = 240

const effectiveCost = (task: Task): number => task.cost.actualCost ?? task.cost.estimatedCost

/** Mirrors the SQL preview pick: an image first, then the lowest output index. */
const previewOf = (resources: TaskResource[]): AdminTaskPreview | undefined => {
  const outputs = [...resources]
    .filter((resource) => resource.direction === 'output')
    .sort((left, right) => (left.kind === 'image' ? 0 : 1) - (right.kind === 'image' ? 0 : 1)
      || (left.outputIndex ?? Number.MAX_SAFE_INTEGER) - (right.outputIndex ?? Number.MAX_SAFE_INTEGER)
      || left.id.localeCompare(right.id))
  const first = outputs[0]
  return first ? { kind: first.kind, resourceId: first.id } : undefined
}

const durationMs = (task: Task): number | undefined => {
  if (!task.completedAt) {
    return undefined
  }
  const startedAt = task.startedAt ?? task.submittedAt ?? task.createdAt
  return Math.max(0, new Date(task.completedAt).getTime() - new Date(startedAt).getTime())
}

const matches = (haystack: string | undefined, needle: string): boolean =>
  Boolean(haystack?.toLowerCase().includes(needle))

const facetsOf = (
  tasks: Task[],
  keyOf: (task: Task) => string | undefined,
  labelOf?: (task: Task) => string | undefined,
): AdminTaskFacetBucket[] => {
  const buckets = new Map<string, AdminTaskFacetBucket>()
  for (const task of tasks) {
    const key = keyOf(task)
    if (!key) {
      continue
    }
    const label = labelOf?.(task)
    const current = buckets.get(key) ?? {
      actualCost: 0,
      key,
      ...(label ? { label } : {}),
      taskCount: 0,
    }
    buckets.set(key, {
      ...current,
      actualCost: current.actualCost + (task.cost.actualCost ?? 0),
      taskCount: current.taskCount + 1,
    })
  }
  return [...buckets.values()]
    .sort((left, right) => right.taskCount - left.taskCount)
    .slice(0, FACET_LIMIT)
}

/**
 * Reads through the task, account and billing doubles rather than keeping its
 * own copies, so a task a route test created is immediately visible to the
 * platform task console.
 */
export class FakeAdminTasksRepository implements AdminTasksRepository {
  constructor(
    private readonly tasks: FakeTaskRepository,
    private readonly accounts: FakeAccountsRepository,
    private readonly billing: FakeBillingRepository,
  ) {}

  async aggregateTasks(query: AdminTaskAggregateQuery): Promise<AdminTaskAggregate> {
    const matched = this.matchingTasks(query)
    const finished = matched.map(durationMs).filter((value): value is number => value !== undefined)

    return {
      byAccount: facetsOf(matched, (task) => task.accountId, (task) => this.ownerOf(task).email),
      byKind: facetsOf(matched, (task) => task.kind),
      byModel: facetsOf(matched, (task) => task.model),
      byProvider: facetsOf(matched, (task) => task.provider),
      byStatus: facetsOf(matched, (task) => task.status),
      totals: {
        accountCount: new Set(matched.map((task) => task.accountId)).size,
        actualCost: matched.reduce((total, task) => total + (task.cost.actualCost ?? 0), 0),
        ...(finished.length > 0
          ? { averageDurationMs: finished.reduce((total, value) => total + value, 0) / finished.length }
          : {}),
        estimatedCost: matched.reduce((total, task) => total + task.cost.estimatedCost, 0),
        failedCount: matched.filter((task) => task.status === 'failed').length,
        runningCount: matched.filter((task) => task.status === 'queued' || task.status === 'running').length,
        succeededCount: matched.filter((task) => task.status === 'succeeded').length,
        taskCount: matched.length,
      },
    }
  }

  async findTask(taskId: string): Promise<AdminTaskRecord | undefined> {
    const task = this.tasks.listAllForTest().find((item) => item.id === taskId)
    return task ? { owner: this.ownerOf(task), task } : undefined
  }

  async listTaskResources(taskId: string): Promise<TaskResource[]> {
    return this.tasks.listResources(taskId)
  }

  async listTaskTransactions(taskId: string): Promise<BillingTransaction[]> {
    return this.billing
      .snapshotTransactions()
      .filter((transaction) => transaction.sourceType === 'task' && transaction.sourceId === taskId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .map(clone)
  }

  async listTasks(query: AdminTaskListQuery): Promise<AdminTaskListResult> {
    const matched = this.matchingTasks(query).sort(comparatorFor(query.sort))
    const page = matched.slice(query.offset, query.offset + query.limit)
    return {
      items: await Promise.all(page.map(async (task) => this.listItemOf(
        task,
        previewOf(await this.tasks.listResources(task.id)),
      ))),
      totalCount: matched.length,
    }
  }

  private listItemOf(task: Task, preview: AdminTaskPreview | undefined): AdminTaskListItem {
    const duration = durationMs(task)
    return {
      ...(task.cost.actualCost === undefined ? {} : { actualCost: task.cost.actualCost }),
      ...(task.completedAt ? { completedAt: task.completedAt } : {}),
      createdAt: task.createdAt,
      credentialSource: getTaskExecutionBinding(task).source,
      ...(duration === undefined ? {} : { durationMs: duration }),
      ...(task.error ? { error: clone(task.error) } : {}),
      estimatedCost: task.cost.estimatedCost,
      ...(task.externalTaskId ? { externalTaskId: task.externalTaskId } : {}),
      id: task.id,
      kind: task.kind,
      mode: task.mode,
      model: task.model,
      outputCount: task.output?.resources.length ?? 0,
      owner: this.ownerOf(task),
      ...(preview ? { preview } : {}),
      prompt: task.config.prompt.slice(0, PROMPT_PREVIEW_LENGTH),
      provider: task.provider,
      retryCount: task.retryCount ?? 0,
      ...(task.startedAt ? { startedAt: task.startedAt } : {}),
      status: task.status,
      updatedAt: task.updatedAt,
      usageAmount: task.cost.actualUsageAmount ?? task.cost.usage.amount,
      usageMetric: task.cost.usage.metric,
    }
  }

  private matchingTasks(query: AdminTaskAggregateQuery): Task[] {
    const needle = query.search?.toLowerCase()
    return this.tasks.listAllForTest().filter((task) => {
      const owner = this.ownerOf(task)
      const cost = effectiveCost(task)
      return (
        (!needle
          || matches(task.id, needle)
          || matches(task.externalTaskId, needle)
          || matches(task.model, needle)
          || matches(task.provider, needle)
          || matches(task.config.prompt, needle)
          || matches(task.accountId, needle)
          || matches(owner.email, needle)
          || matches(owner.username, needle)
          || matches(owner.displayName, needle))
        && (!query.accountId || task.accountId === query.accountId)
        && (!query.userId || owner.userId === query.userId)
        && (!query.kind || task.kind === query.kind)
        && (!query.status || task.status === query.status)
        && (!query.mode || task.mode === query.mode)
        && (!query.credentialSource || getTaskExecutionBinding(task).source === query.credentialSource)
        && (!query.provider || matches(task.provider, query.provider.toLowerCase()))
        && (!query.model || matches(task.model, query.model.toLowerCase()))
        && (!query.createdFrom || task.createdAt >= query.createdFrom)
        && (!query.createdTo || task.createdAt <= query.createdTo)
        && (query.costMin === undefined || cost >= query.costMin)
        && (query.costMax === undefined || cost <= query.costMax)
      )
    })
  }

  private ownerOf(task: Task): AdminTaskOwner {
    const account = this.accounts.snapshotAccounts().find((item) => item.id === task.accountId)
    const user = account
      ? this.accounts.snapshotUsers().find((item) => item.id === account.ownerUserId)
      : undefined
    return {
      accountId: task.accountId,
      ...(account?.name ? { accountName: account.name } : {}),
      ...(user?.displayName ? { displayName: user.displayName } : {}),
      ...(user?.email ? { email: user.email } : {}),
      ...(user?.id ? { userId: user.id } : {}),
      ...(user?.username ? { username: user.username } : {}),
    }
  }
}

const comparatorFor = (sort: AdminTaskListQuery['sort']) => (left: Task, right: Task): number => {
  switch (sort) {
    case 'created_asc':
      return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    case 'cost_desc':
      return effectiveCost(right) - effectiveCost(left) || right.id.localeCompare(left.id)
    case 'cost_asc':
      return effectiveCost(left) - effectiveCost(right) || left.id.localeCompare(right.id)
    case 'duration_desc':
      return (durationMs(right) ?? -1) - (durationMs(left) ?? -1) || right.id.localeCompare(left.id)
    case 'updated_desc':
      return right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id)
    default:
      return right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
  }
}
