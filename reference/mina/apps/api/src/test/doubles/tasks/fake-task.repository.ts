
import type { NodeExecutionOutput, Task, TaskResource } from '@mina/contracts/modules/tasks'
import type { TaskProviderReceipt, TaskProviderResult } from '../../../modules/tasks/provider-receipt'

import type { ListTasksInput, ListTasksResult, TaskCreateResult, TaskRepository } from '../../../modules/tasks/tasks.repository'
import { getTaskExecutionBinding, TaskExecutionLostError, withTaskExecutionBinding } from '../../../modules/tasks/execution-binding'
import { clone } from '../shared/clone'
import { assertPersistedMediaUrl, preparePersistedTaskOutput } from '../../../modules/tasks/output/persisted-task-output'

const cursorSeparator = '|'
const cloneTask = (task: Task): Task => withTaskExecutionBinding(clone(task), getTaskExecutionBinding(task))

const cursorFromTask = (task: Task): string => `${task.createdAt}${cursorSeparator}${task.id}`

const parseCursor = (cursor: string): { createdAt: string; id?: string } => {
  const [createdAt, ...idParts] = cursor.split(cursorSeparator)
  const id = idParts.join(cursorSeparator)
  return id ? { createdAt: createdAt ?? '', id } : { createdAt: createdAt ?? '' }
}

const isBeforeCursor = (task: Task, cursor: string): boolean => {
  const parsed = parseCursor(cursor)
  if (task.createdAt !== parsed.createdAt) {
    return task.createdAt < parsed.createdAt
  }
  return parsed.id ? task.id < parsed.id : false
}

export class FakeTaskRepository implements TaskRepository {
  readonly #resources = new Map<string, TaskResource[]>()
  readonly #tasks = new Map<string, Task>()
  readonly #leaseUntil = new Map<string, number>()
  readonly #receipts = new Map<string, TaskProviderReceipt>()

  async beginProviderSubmission(task: Task): Promise<{ created: boolean; receipt: TaskProviderReceipt }> {
    this.assertOwnedExecution(task)
    const existing = this.#receipts.get(task.id)
    if (existing) return { created: false, receipt: clone(existing) }
    const receipt: TaskProviderReceipt = { submissionToken: crypto.randomUUID(), state: 'submitting' }
    this.#receipts.set(task.id, receipt)
    return { created: true, receipt: clone(receipt) }
  }

  async findProviderReceipt(task: Task): Promise<TaskProviderReceipt | undefined> {
    if (this.#tasks.get(task.id)?.accountId !== task.accountId) return undefined
    const receipt = this.#receipts.get(task.id)
    return receipt ? clone(receipt) : undefined
  }

  async recordProviderResult(task: Task, submissionToken: string, result: TaskProviderResult): Promise<TaskProviderReceipt> {
    const receipt = await this.findProviderReceipt(task)
    if (!receipt || receipt.submissionToken !== submissionToken) throw new TaskExecutionLostError(task.id)
    if (receipt.result && (receipt.result.status !== 'submitted' || result.status === 'submitted')) return receipt
    const saved: TaskProviderReceipt = { ...receipt, result: clone(result), state: 'ready' }
    this.#receipts.set(task.id, saved)
    return clone(saved)
  }

  async markProviderSubmissionUnknown(task: Task, submissionToken: string): Promise<void> {
    const receipt = await this.findProviderReceipt(task)
    if (receipt?.submissionToken === submissionToken && !receipt.result) {
      this.#receipts.set(task.id, { ...receipt, state: 'unknown' })
    }
  }

  async saveProviderOutput(task: Task, stage: 'finalizedOutput' | 'processedOutput', output: NodeExecutionOutput): Promise<void> {
    this.assertOwnedExecution(task)
    const receipt = this.#receipts.get(task.id)
    if (receipt?.result?.status !== 'succeeded') throw new Error('Successful provider receipt is required before saving output.')
    this.#receipts.set(task.id, { ...receipt, [stage]: clone(preparePersistedTaskOutput(output)) })
  }

  async appendResources(taskId: string, resources: TaskResource[]): Promise<void> {
    const existing = this.#resources.get(taskId) ?? []
    this.#resources.set(taskId, this.mergeResources(existing, resources))
  }

  async claimQueuedTask(id: string, leaseSeconds: number): Promise<Task | undefined> {
    return this.claim(1, leaseSeconds, task => task.id === id && task.status === 'queued' && this.isDue(task))[0]
  }

  async claimPreparingTasks(limit: number, leaseSeconds: number, changed?: readonly string[]): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, task => task.status === 'preparing' && (changed ? changed.includes(task.id) : this.isDue(task)))
  }

  async claimExpiredRunningTasks(limit: number, leaseSeconds: number): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, task => task.status === 'running' && Boolean(task.expiresAt) &&
      new Date(task.expiresAt!).getTime() <= Date.now())
  }

  async claimQueuedTasksForStart(limit: number, leaseSeconds: number): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, task => task.status === 'queued' && this.isDue(task))
  }

  async claimRunningAsyncTasksForPolling(limit: number, leaseSeconds: number): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, task => task.status === 'running' && this.isDue(task))
  }

  private isDue(task: Task): boolean {
    return !task.nextRetryAt || new Date(task.nextRetryAt).getTime() <= Date.now()
  }

  private claim(limit: number, leaseSeconds: number, eligible: (task: Task) => boolean): Task[] {
    if (limit < 1) return []
    const claimed = [...this.#tasks.values()].filter(task => eligible(task) && (this.#leaseUntil.get(task.id) ?? 0) <= Date.now())
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(0, limit)
    return claimed.map(task => {
      const leased = withTaskExecutionBinding(task, { ...getTaskExecutionBinding(task),
        lease: { token: crypto.randomUUID(), status: task.status } })
      this.#leaseUntil.set(task.id, Date.now() + leaseSeconds * 1000)
      this.#tasks.set(task.id, cloneTask(leased))
      return cloneTask(leased)
    })
  }

  async renewLease(task: Task, leaseSeconds: number): Promise<boolean> {
    const current = this.#tasks.get(task.id)
    const token = getTaskExecutionBinding(task).lease?.token
    if (!current || !token || token !== getTaskExecutionBinding(current).lease?.token ||
      (this.#leaseUntil.get(task.id) ?? 0) <= Date.now() || !['preparing', 'queued', 'running'].includes(current.status) ||
      (current.expiresAt && new Date(current.expiresAt).getTime() <= Date.now())) return false
    this.#leaseUntil.set(task.id, Date.now() + leaseSeconds * 1000)
    return true
  }

  async releaseLease(task: Task): Promise<void> {
    const current = this.#tasks.get(task.id)
    if (current && getTaskExecutionBinding(task).lease?.token === getTaskExecutionBinding(current).lease?.token) {
      this.clearLease(current)
    }
  }

  private clearLease(task: Task): Task {
    const { lease: _lease, ...binding } = getTaskExecutionBinding(task)
    const released = withTaskExecutionBinding(task, binding)
    this.#tasks.set(task.id, cloneTask(released))
    this.#leaseUntil.delete(task.id)
    return cloneTask(released)
  }

  async cancel(id: string, accountId: string): Promise<Task> {
    const current = this.#tasks.get(id)
    if (!current || current.accountId !== accountId) throw new Error('Task was not found during cancellation.')
    if (!['preparing', 'queued', 'running'].includes(current.status)) return cloneTask(current)
    const timestamp = new Date().toISOString()
    return this.clearLease({ ...current, status: 'cancelled', nextRetryAt: undefined, completedAt: timestamp, updatedAt: timestamp })
  }

  private assertOwnedExecution(task: Task): void {
    const current = this.#tasks.get(task.id)
    const lease = getTaskExecutionBinding(task).lease
    if (!current || !lease || current.accountId !== task.accountId || lease.token !== getTaskExecutionBinding(current).lease?.token ||
      current.status !== lease.status || !['preparing', 'queued', 'running'].includes(current.status) ||
      (this.#leaseUntil.get(task.id) ?? 0) <= Date.now()) throw new TaskExecutionLostError(task.id)
  }

  async assertExecution(task: Task): Promise<void> { this.assertOwnedExecution(task) }

  async create(task: Task, resources: TaskResource[]): Promise<TaskCreateResult> {
    if (task.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(task.accountId, task.idempotencyKey)
      if (existing) {
        return { created: false, task: existing }
      }
    }

    this.#tasks.set(task.id, cloneTask(task))
    this.#resources.set(task.id, resources.map(clone))
    return { created: true, task: cloneTask(task) }
  }

  async completeWithResources(task: Task, resources: TaskResource[]): Promise<Task> {
    const persistedTask = this.#tasks.get(task.id)
    if (persistedTask && ['succeeded', 'failed', 'cancelled'].includes(persistedTask.status)) {
      return cloneTask(persistedTask)
    }
    this.assertOwnedExecution(task)
    const completedTask = task.output ? withTaskExecutionBinding({ ...task,
      output: preparePersistedTaskOutput(task.output) }, getTaskExecutionBinding(task)) : task
    for (const resource of resources) {
      if (resource.direction === 'output') assertPersistedMediaUrl(resource.url)
    }
    const existing = this.#resources.get(task.id) ?? []
    this.#resources.set(task.id, this.mergeResources(existing, resources))
    const receipt = this.#receipts.get(task.id)
    if (completedTask.status === 'succeeded' && completedTask.output && receipt?.result?.status === 'succeeded') {
      const { finalizedOutput: _finalized, processedOutput: _processed, ...rest } = receipt
      this.#receipts.set(task.id, { ...rest, result: { ...receipt.result, output: clone(completedTask.output) } })
    }
    return this.clearLease(completedTask)
  }

  async findById(id: string): Promise<Task | undefined> {
    const task = this.#tasks.get(id)
    return task ? cloneTask(task) : undefined
  }

  async findByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<Task | undefined> {
    const task = [...this.#tasks.values()].find((item) =>
      item.accountId === accountId && item.idempotencyKey === idempotencyKey)
    return task ? cloneTask(task) : undefined
  }

  async list(input: ListTasksInput): Promise<ListTasksResult> {
    const rows = [...this.#tasks.values()]
      .filter((task) =>
        task.accountId === input.accountId &&
        (!input.kind || task.kind === input.kind) &&
        (!input.status || task.status === input.status) &&
        (!input.provider || task.provider === input.provider) &&
        (!input.model || task.model === input.model) &&
        (!input.cursor || isBeforeCursor(task, input.cursor))
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
    const page = rows.slice(0, input.limit)
    const next = rows[input.limit]
    const last = page.at(-1)
    return {
      items: page.map(cloneTask),
      ...(next && last ? { nextCursor: cursorFromTask(last) } : {}),
    }
  }

  async listResources(taskId: string): Promise<TaskResource[]> {
    return (this.#resources.get(taskId) ?? []).map(clone)
  }

  listAllResourcesForTest(): TaskResource[] {
    return [...this.#resources.values()].flat().map(clone)
  }

  listAllForTest(): Task[] {
    return [...this.#tasks.values()].map(cloneTask)
  }

  seedTask(task: Task): void {
    this.clearLease(task)
  }

  async update(task: Task): Promise<Task> {
    this.assertOwnedExecution(task)
    if (!['preparing', 'queued', 'running'].includes(task.status)) return this.clearLease(task)
    const updated = withTaskExecutionBinding(task, { ...getTaskExecutionBinding(task),
      lease: { token: getTaskExecutionBinding(task).lease!.token, status: task.status } })
    this.#tasks.set(task.id, cloneTask(updated))
    return cloneTask(updated)
  }

  private mergeResources(existing: TaskResource[], resources: TaskResource[]): TaskResource[] {
    const byId = new Map(existing.map((resource) => [resource.id, clone(resource)]))
    for (const resource of resources) {
      const current = byId.get(resource.id)
      if (
        current &&
        (current.accountId !== resource.accountId ||
          current.taskId !== resource.taskId ||
          current.direction !== resource.direction)
      ) {
        throw new Error(`Task resource ${resource.id} conflicts with another task.`)
      }
      if (!current) {
        byId.set(resource.id, clone(resource))
      }
    }
    return [...byId.values()]
  }
}
