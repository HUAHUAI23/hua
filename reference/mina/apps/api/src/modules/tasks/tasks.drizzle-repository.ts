import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { BillingMetric, NodeExecutionOutput, Task, TaskResource } from '@mina/contracts/modules/tasks'
import { TaskQuotaChargeSchema, TaskResourceSchema, TaskSchema } from '@mina/contracts/modules/tasks'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { appLogger } from '../../lib/logger/logger'
import { billingHolds, taskProviderReceipts, taskResources, tasks } from '../../db/schema'
import type { TaskProviderReceipt, TaskProviderResult } from './provider-receipt'
import { assertPersistedMediaUrl, preparePersistedTaskOutput } from './output/persisted-task-output'
import { settleBillingHoldInTransaction } from '../billing/billing.drizzle-settlement'
import { getTaskExecutionBinding, TaskExecutionLostError, withTaskExecutionBinding } from './execution-binding'
import type {
  ListTasksInput,
  ListTasksResult,
  TaskBillingCaptureInput,
  TaskCreateResult,
  TaskRepository,
} from './tasks.repository'

type TaskRow = typeof tasks.$inferSelect
type TaskInsert = typeof tasks.$inferInsert
type TaskResourceRow = typeof taskResources.$inferSelect
type TaskResourceInsert = typeof taskResources.$inferInsert

const toIso = (value: Date): string => value.toISOString()
const cursorSeparator = '|'

const cursorFromTask = (task: Pick<TaskRow, 'createdAt' | 'id'>): string =>
  `${toIso(task.createdAt)}${cursorSeparator}${task.id}`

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

const toDate = (value: string | undefined): Date | null => (value ? new Date(value) : null)

const leaseDeadline = (seconds: number) => sql`clock_timestamp() + ${seconds} * interval '1 second'`
const leaseAvailable = () => or(isNull(tasks.leaseExpiresAt), sql`${tasks.leaseExpiresAt} <= clock_timestamp()`)
const retryDue = () => or(isNull(tasks.nextRetryAt), sql`${tasks.nextRetryAt} <= clock_timestamp()`)
const terminal = (status: Task['status']) => status === 'succeeded' || status === 'failed' || status === 'cancelled'

const receiptFromRow = (row: typeof taskProviderReceipts.$inferSelect): TaskProviderReceipt => ({
  submissionToken: row.submissionToken,
  state: row.state,
  ...(row.result ? { result: row.result as TaskProviderResult } : {}),
  ...(row.finalizedOutput ? { finalizedOutput: row.finalizedOutput } : {}),
  ...(row.processedOutput ? { processedOutput: row.processedOutput } : {}),
})

const executionPredicate = (task: Task) => {
  const lease = getTaskExecutionBinding(task).lease
  if (!lease || terminal(lease.status)) throw new TaskExecutionLostError(task.id)
  return and(eq(tasks.id, task.id), eq(tasks.accountId, task.accountId), eq(tasks.status, lease.status),
    eq(tasks.leaseToken, lease.token), sql`${tasks.leaseExpiresAt} > clock_timestamp()`)
}

const roundAmount = (amount: number): number => Math.round(amount * 1_000_000) / 1_000_000

const taskErrorFromRow = (row: TaskRow): Task['error'] | undefined => {
  if (!row.errorCode) {
    return undefined
  }

  return {
    code: row.errorCode,
    message: row.errorMessage ?? row.errorDebugMessage ?? 'Task execution failed.',
    ...(row.errorMessageKey ? { messageKey: row.errorMessageKey } : {}),
    ...(row.errorParams ? { params: row.errorParams } : {}),
    ...(row.errorDebugMessage ? { debugMessage: row.errorDebugMessage } : {}),
  }
}

/**
 * The membership-quota attribution is optional bookkeeping: one that does not parse is
 * dropped (its refund is skipped) rather than failing the task read. A task row that cannot
 * be read stalls every claim batch it falls into, for every account.
 */
const quotaChargeFromRow = (row: TaskRow): { quota?: Task['cost']['quota'] } => {
  if (!row.quotaCharge) return {}
  const parsed = TaskQuotaChargeSchema.safeParse(row.quotaCharge)
  if (parsed.success) return { quota: parsed.data }
  appLogger.warn({ taskId: row.id, quotaCharge: row.quotaCharge }, 'Ignoring an unreadable task quota charge.')
  return {}
}

export const taskFromRow = (row: TaskRow): Task =>
  withTaskExecutionBinding(TaskSchema.parse({
    id: row.id,
    ...(row.idempotencyKey ? { idempotencyKey: row.idempotencyKey } : {}),
    accountId: row.accountId,
    kind: row.kind,
    mode: row.mode,
    provider: row.provider,
    model: row.model,
    status: row.status,
    config: row.config,
    ...(row.externalTaskId ? { externalTaskId: row.externalTaskId } : {}),
    ...(row.providerStatus ? { providerStatus: row.providerStatus } : {}),
    ...(row.providerMetadata ? { providerMetadata: row.providerMetadata } : {}),
    cost: {
      billingMode: row.credentialSource === 'user' ? 'byok' : 'platform_credit',
      estimatedCost: Number(row.estimatedCost),
      ...(row.actualCost !== null ? { actualCost: Number(row.actualCost) } : {}),
      ...(row.actualUsageAmount !== null ? { actualUsageAmount: Number(row.actualUsageAmount) } : {}),
      ...(row.billingHoldId ? { billingHoldId: row.billingHoldId } : {}),
      ...quotaChargeFromRow(row),
      usage: {
        metric: row.usageMetric as BillingMetric,
        amount: Number(row.estimatedUsageAmount),
      },
    },
    ...(row.output ? { output: row.output } : {}),
    ...(taskErrorFromRow(row) ? { error: taskErrorFromRow(row) } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    ...(row.submittedAt ? { submittedAt: toIso(row.submittedAt) } : {}),
    ...(row.startedAt ? { startedAt: toIso(row.startedAt) } : {}),
    ...(row.lastPolledAt ? { lastPolledAt: toIso(row.lastPolledAt) } : {}),
    ...(row.nextRetryAt ? { nextRetryAt: toIso(row.nextRetryAt) } : {}),
    ...(row.expiresAt ? { expiresAt: toIso(row.expiresAt) } : {}),
    ...(row.completedAt ? { completedAt: toIso(row.completedAt) } : {}),
    retryCount: row.retryCount,
  }), {
    source: row.credentialSource,
    ...(row.credentialVersionId ? { credentialVersionId: row.credentialVersionId } : {}),
    ...(row.platformChannelId ? { platformChannelId: row.platformChannelId } : {}),
    ...(row.reviewSpace ? { reviewSpace: row.reviewSpace } : {}),
    ...(row.executionAuthorization != null ? { authorization: row.executionAuthorization as NonNullable<ReturnType<typeof getTaskExecutionBinding>['authorization']> } : {}),
    ...(row.leaseToken ? { lease: { token: row.leaseToken, status: row.status } } : {}),
  })

/**
 * The paying pool and, once a channel accepted the submission, that channel: a platform channel
 * for platform-credit tasks, a connection version for BYOK ones. The database rejects the wrong
 * pairing, so it is checked here first to name the task instead of surfacing a check violation.
 */
const credentialBindingColumns = (task: Task): { credentialSource: CredentialSource; credentialVersionId: string | null; platformChannelId: string | null; reviewSpace: string | null } => {
  const binding = getTaskExecutionBinding(task)
  if ((binding.source === 'user' && binding.platformChannelId) || (binding.source === 'system' && binding.credentialVersionId)) {
    throw new Error(`Task ${task.id} is bound to a channel of the other pool.`)
  }
  return {
    credentialSource: binding.source,
    credentialVersionId: binding.credentialVersionId ?? null,
    platformChannelId: binding.platformChannelId ?? null,
    reviewSpace: binding.reviewSpace ?? null,
  }
}

const taskInsertFromTask = (task: Task): TaskInsert => ({
  ...credentialBindingColumns(task),
  executionAuthorization: getTaskExecutionBinding(task).authorization ?? null,
  id: task.id,
  idempotencyKey: task.idempotencyKey ?? null,
  accountId: task.accountId,
  kind: task.kind,
  mode: task.mode,
  provider: task.provider,
  model: task.model,
  status: task.status,
  config: task.config,
  externalTaskId: task.externalTaskId ?? null,
  providerStatus: task.providerStatus ?? null,
  providerMetadata: task.providerMetadata ?? null,
  estimatedCost: String(task.cost.estimatedCost),
  actualCost: task.cost.actualCost === undefined ? null : String(task.cost.actualCost),
  billingHoldId: task.cost.billingHoldId ?? null,
  quotaCharge: task.cost.quota ?? null,
  usageMetric: task.cost.usage.metric,
  estimatedUsageAmount: String(task.cost.usage.amount),
  actualUsageAmount: task.cost.actualUsageAmount === undefined ? null : String(task.cost.actualUsageAmount),
  output: task.output ? preparePersistedTaskOutput(task.output) : null,
  errorCode: task.error?.code ?? null,
  errorMessageKey: task.error?.messageKey ?? null,
  errorParams: task.error?.params ?? null,
  errorMessage: task.error?.message ?? null,
  errorDebugMessage: task.error?.debugMessage ?? null,
  retryCount: task.retryCount ?? 0,
  nextRetryAt: toDate(task.nextRetryAt),
  submittedAt: toDate(task.submittedAt),
  lastPolledAt: toDate(task.lastPolledAt),
  expiresAt: toDate(task.expiresAt),
  startedAt: toDate(task.startedAt),
  completedAt: toDate(task.completedAt),
  createdAt: new Date(task.createdAt),
  updatedAt: new Date(task.updatedAt),
})

const taskUpdateFromTask = (task: Task): Partial<TaskInsert> => ({
  ...credentialBindingColumns(task),
  idempotencyKey: task.idempotencyKey ?? null,
  accountId: task.accountId,
  kind: task.kind,
  mode: task.mode,
  provider: task.provider,
  model: task.model,
  status: task.status,
  config: task.config,
  externalTaskId: task.externalTaskId ?? null,
  providerStatus: task.providerStatus ?? null,
  providerMetadata: task.providerMetadata ?? null,
  estimatedCost: String(task.cost.estimatedCost),
  actualCost: task.cost.actualCost === undefined ? null : String(task.cost.actualCost),
  billingHoldId: task.cost.billingHoldId ?? null,
  usageMetric: task.cost.usage.metric,
  estimatedUsageAmount: String(task.cost.usage.amount),
  actualUsageAmount: task.cost.actualUsageAmount === undefined ? null : String(task.cost.actualUsageAmount),
  output: task.output ? preparePersistedTaskOutput(task.output) : null,
  errorCode: task.error?.code ?? null,
  errorMessageKey: task.error?.messageKey ?? null,
  errorParams: task.error?.params ?? null,
  errorMessage: task.error?.message ?? null,
  errorDebugMessage: task.error?.debugMessage ?? null,
  retryCount: task.retryCount ?? 0,
  startedAt: toDate(task.startedAt),
  completedAt: toDate(task.completedAt),
  nextRetryAt: toDate(task.nextRetryAt),
  submittedAt: toDate(task.submittedAt),
  lastPolledAt: toDate(task.lastPolledAt),
  expiresAt: toDate(task.expiresAt),
  updatedAt: new Date(task.updatedAt),
})

export const taskResourceFromRow = (row: TaskResourceRow): TaskResource =>
  TaskResourceSchema.parse({
    id: row.id,
    accountId: row.accountId,
    taskId: row.taskId,
    direction: row.direction,
    kind: row.kind,
    url: row.url,
    ...(row.role ? { role: row.role } : {}),
    ...(row.outputIndex !== null ? { outputIndex: row.outputIndex } : {}),
    ...(row.mediaObjectId ? { mediaObjectId: row.mediaObjectId } : {}),
    ...(row.slot ? { slot: row.slot } : {}),
    ...(row.slotItemId ? { slotItemId: row.slotItemId } : {}),
    ...(row.slotOrder !== null ? { slotOrder: row.slotOrder } : {}),
    ...(row.source ? { source: row.source } : {}),
    ...(row.metadata ? { metadata: row.metadata } : {}),
  })

const taskResourceInsertFromResource = (resource: TaskResource): TaskResourceInsert => ({
  id: resource.id,
  accountId: resource.accountId,
  taskId: resource.taskId,
  direction: resource.direction,
  kind: resource.kind,
  url: resource.url,
  role: resource.role ?? null,
  outputIndex: resource.outputIndex ?? null,
  mediaObjectId: resource.mediaObjectId ?? null,
  slot: resource.slot ?? null,
  slotItemId: resource.slotItemId ?? null,
  slotOrder: resource.slotOrder ?? null,
  source: resource.source ?? null,
  metadata: resource.metadata ?? null,
})

const persistTaskResourcesIdempotently = async (
  tx: MinaDbTransaction,
  resources: TaskResource[],
): Promise<TaskResource[]> => {
  if (resources.length === 0) {
    return []
  }
  for (const resource of resources) {
    if (resource.direction === 'output') assertPersistedMediaUrl(resource.url)
  }
  await tx
    .insert(taskResources)
    .values(resources.map(taskResourceInsertFromResource))
    .onConflictDoNothing({ target: taskResources.id })

  const ids = [...new Set(resources.map((resource) => resource.id))]
  const rows = await tx
    .select()
    .from(taskResources)
    .where(inArray(taskResources.id, ids))
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  for (const resource of resources) {
    const row = rowsById.get(resource.id)
    if (!row) {
      throw new Error(`Task resource ${resource.id} was not persisted.`)
    }
    if (
      row.accountId !== resource.accountId ||
      row.taskId !== resource.taskId ||
      row.direction !== resource.direction
    ) {
      throw new Error(`Task resource ${resource.id} conflicts with another task.`)
    }
  }
  return rows.map(taskResourceFromRow)
}

export const reconcileTaskOutputResources = (task: Task, persisted: TaskResource[]): Task => {
  if (!task.output || persisted.length === 0) {
    return task
  }
  const resourcesById = new Map(persisted.map((resource) => [resource.id, resource]))
  // Re-attached deliberately: the binding lives on a symbol and schema parsing returns a fresh
  // object without it, which would leave a BYOK task claiming a user credential it can no longer
  // name -- a combination the tasks_credential_binding_check rejects at write time.
  const output = preparePersistedTaskOutput({
    ...task.output,
    resources: task.output.resources.map((resource) => {
      const existing = resourcesById.get(resource.id)
      if (!existing || existing.direction !== 'output') return resource
      return {
        id: existing.id,
        kind: existing.kind,
        url: existing.url,
        role: existing.role ?? resource.role,
        index: existing.outputIndex ?? resource.index,
        ...(existing.mediaObjectId ? { mediaObjectId: existing.mediaObjectId } : {}),
        ...(existing.metadata ? { metadata: existing.metadata } : {}),
      }
    }),
  })
  return withTaskExecutionBinding(TaskSchema.parse({
    ...task,
    output,
  }), getTaskExecutionBinding(task))
}

/** Runs inside completion's transaction, after output/resources and any billing capture succeeded. */
const compactSuccessfulProviderReceipt = async (tx: MinaDbTransaction, task: Task): Promise<void> => {
  if (task.status !== 'succeeded' || !task.output) return
  const output = preparePersistedTaskOutput(task.output)
  if (task.cost.billingHoldId) {
    const [hold] = await tx.select({ status: billingHolds.status, accountId: billingHolds.accountId, sourceId: billingHolds.sourceId })
      .from(billingHolds).where(eq(billingHolds.id, task.cost.billingHoldId)).limit(1)
    if (!hold || hold.accountId !== task.accountId || hold.sourceId !== task.id) throw new Error('Billing hold does not belong to the task.')
    if (hold.status !== 'captured') return
  }
  await tx.update(taskProviderReceipts).set({
    // Preserve the submission, route, usage and provider metadata; replace the raw media payload.
    result: sql`jsonb_set(${taskProviderReceipts.result}, '{output}', ${JSON.stringify(output)}::jsonb)`,
    finalizedOutput: null,
    processedOutput: null,
    updatedAt: new Date(task.completedAt ?? task.updatedAt),
  }).where(and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId),
    eq(taskProviderReceipts.state, 'ready'), sql`${taskProviderReceipts.result}->>'status' = 'succeeded'`))
}

const lockTaskForCompletion = async (
  tx: MinaDbTransaction,
  task: Task,
): Promise<TaskRow> => {
  const [row] = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, task.id), eq(tasks.accountId, task.accountId)))
    .for('update')
    .limit(1)
  if (!row) {
    throw new Error('Task was not found during completion.')
  }
  return row
}

const assertExecutionInTransaction = async (tx: MinaDbTransaction, task: Task): Promise<void> => {
  const [row] = await tx.select({ id: tasks.id }).from(tasks).where(executionPredicate(task)).limit(1)
  if (!row) throw new TaskExecutionLostError(task.id)
}

const lockTaskForTermination = async (tx: MinaDbTransaction, id: string, accountId: string): Promise<TaskRow> => {
  const [candidate] = await tx.select({ billingHoldId: tasks.billingHoldId }).from(tasks)
    .where(and(eq(tasks.id, id), eq(tasks.accountId, accountId))).limit(1)
  if (!candidate) throw new Error('Task was not found during termination.')
  // Same order as successful completion: hold -> task -> account. Cancellation must not take
  // the task lock first or it can deadlock with a concurrently captured hold.
  if (candidate.billingHoldId) {
    const [hold] = await tx.select().from(billingHolds).where(eq(billingHolds.id, candidate.billingHoldId)).for('update')
    if (!hold || hold.accountId !== accountId || hold.sourceId !== id) throw new Error('Billing hold does not belong to the task.')
  }
  const [row] = await tx.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.accountId, accountId))).for('update')
  if (!row || row.billingHoldId !== candidate.billingHoldId) throw new Error('Task billing identity changed during termination.')
  return row
}

const releaseTaskHoldInTransaction = async (tx: MinaDbTransaction, row: TaskRow): Promise<void> => {
  if (!row.billingHoldId) return
  const [hold] = await tx.select().from(billingHolds).where(eq(billingHolds.id, row.billingHoldId)).limit(1)
  if (!hold || hold.accountId !== row.accountId || hold.sourceId !== row.id) throw new Error('Billing hold does not belong to the task.')
  const timestamp = toIso(row.updatedAt)
  await settleBillingHoldInTransaction(tx, {
    captureAmount: 0, holdId: hold.id, refundedAmount: Number(hold.originalAmount), status: 'released', timestamp,
    refundTransaction: {
      accountId: hold.accountId, amount: Number(hold.originalAmount), currency: hold.currency,
      description: row.status === 'cancelled' ? 'Task cancellation refund.' : 'Task failure refund.',
      holdId: hold.id, id: `billing_txn_${crypto.randomUUID()}`, idempotencyKey: `${hold.operationKey}:release`,
      metadata: { billingMetric: row.usageMetric, model: row.model, provider: row.provider,
        taskId: row.id, taskKind: row.kind, reason: row.status === 'cancelled' ? 'cancelled' : row.errorCode ?? 'TASK_FAILED' },
      billingMetric: row.usageMetric, model: row.model, provider: row.provider, taskKind: row.kind,
      sourceId: hold.sourceId, sourceType: hold.sourceType, timestamp, type: 'task_refund',
    },
  })
}

export class DrizzleTaskRepository implements TaskRepository {
  readonly releasesBillingHoldsAtomically = true
  readonly chargesQuotaAtomically = true
  constructor(private readonly db: MinaDbClient) {}

  async assertExecution(task: Task): Promise<void> {
    const [owned] = await this.db.select({ id: tasks.id }).from(tasks).where(executionPredicate(task)).limit(1)
    if (!owned) throw new TaskExecutionLostError(task.id)
  }

  async beginProviderSubmission(task: Task): Promise<{ created: boolean; receipt: TaskProviderReceipt }> {
    return this.db.transaction(async tx => {
      await lockTaskForCompletion(tx, task)
      await assertExecutionInTransaction(tx, task)
      const [inserted] = await tx.insert(taskProviderReceipts).values({
        taskId: task.id, accountId: task.accountId, submissionToken: crypto.randomUUID(), state: 'submitting',
      }).onConflictDoNothing({ target: taskProviderReceipts.taskId }).returning()
      const [row] = inserted ? [inserted] : await tx.select().from(taskProviderReceipts)
        .where(and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId)))
      if (!row) throw new Error('Task provider receipt owner mismatch.')
      return { created: Boolean(inserted), receipt: receiptFromRow(row) }
    })
  }

  async findProviderReceipt(task: Task): Promise<TaskProviderReceipt | undefined> {
    const [row] = await this.db.select().from(taskProviderReceipts)
      .where(and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId)))
    return row ? receiptFromRow(row) : undefined
  }

  async recordProviderResult(task: Task, submissionToken: string, result: TaskProviderResult): Promise<TaskProviderReceipt> {
    const identity = and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId),
      eq(taskProviderReceipts.submissionToken, submissionToken))
    // A late paid response is evidence, even if its execution lease was cancelled. Never let an
    // older submitted response replace a terminal result. This write cannot mutate task status.
    const [saved] = await this.db.update(taskProviderReceipts).set({ result, state: 'ready', updatedAt: sql`clock_timestamp()` })
      .where(and(identity, or(isNull(taskProviderReceipts.result),
        ...(result.status === 'submitted' ? [] : [sql`${taskProviderReceipts.result}->>'status' = 'submitted'`]))))
      .returning()
    if (saved) return receiptFromRow(saved)
    const [existing] = await this.db.select().from(taskProviderReceipts).where(identity)
    if (!existing) throw new TaskExecutionLostError(task.id)
    return receiptFromRow(existing)
  }

  async markProviderSubmissionUnknown(task: Task, submissionToken: string): Promise<void> {
    await this.db.update(taskProviderReceipts).set({ state: 'unknown', updatedAt: sql`clock_timestamp()` })
      .where(and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId),
        eq(taskProviderReceipts.submissionToken, submissionToken), isNull(taskProviderReceipts.result)))
  }

  async saveProviderOutput(task: Task, stage: 'finalizedOutput' | 'processedOutput', output: NodeExecutionOutput): Promise<void> {
    await this.db.transaction(async tx => {
      await lockTaskForCompletion(tx, task)
      await assertExecutionInTransaction(tx, task)
      const persistedOutput = preparePersistedTaskOutput(output)
      const [saved] = await tx.update(taskProviderReceipts).set({ [stage]: persistedOutput, updatedAt: sql`clock_timestamp()` })
        .where(and(eq(taskProviderReceipts.taskId, task.id), eq(taskProviderReceipts.accountId, task.accountId),
          sql`${taskProviderReceipts.result}->>'status' = 'succeeded'`)).returning({ id: taskProviderReceipts.taskId })
      if (!saved) throw new Error('Successful provider receipt is required before saving output.')
    })
  }

  async claimQueuedTask(id: string, leaseSeconds: number): Promise<Task | undefined> {
    return (await this.claim(1, leaseSeconds, and(eq(tasks.id, id), eq(tasks.status, 'queued'), retryDue())))[0]
  }

  async claimQueuedTasksForStart(limit: number, leaseSeconds: number): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, and(eq(tasks.status, 'queued'), retryDue()))
  }

  async claimPreparingTasks(limit: number, leaseSeconds: number, changed?: readonly string[]): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, and(eq(tasks.status, 'preparing'), changed ? inArray(tasks.id, [...changed]) : retryDue()), tasks.updatedAt)
  }

  async claimExpiredRunningTasks(limit: number, leaseSeconds: number): Promise<Task[]> {
    return this.claim(limit, leaseSeconds, and(eq(tasks.status, 'running'), isNotNull(tasks.expiresAt),
      sql`${tasks.expiresAt} <= clock_timestamp()`), tasks.expiresAt)
  }

  async claimRunningAsyncTasksForPolling(limit: number, leaseSeconds: number): Promise<Task[]> {
    // Also resumes synchronous results and submissions interrupted before their provider id was
    // attached. Recovery never starts another generation for these running tasks.
    return this.claim(limit, leaseSeconds, and(eq(tasks.status, 'running'), retryDue()), tasks.updatedAt)
  }

  private async claim(limit: number, leaseSeconds: number, predicate: SQL | undefined,
    order: typeof tasks.createdAt | typeof tasks.updatedAt | typeof tasks.expiresAt = tasks.createdAt): Promise<Task[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) return []
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0) throw new Error('Task lease must be positive.')
    return this.db.transaction(async tx => {
      const claimed = await tx.select({ id: tasks.id }).from(tasks)
        .where(and(predicate, leaseAvailable())).orderBy(asc(order), asc(tasks.id))
        .limit(limit).for('update', { skipLocked: true })
      if (!claimed.length) return []
      const rows = await tx.update(tasks).set({ leaseToken: crypto.randomUUID(), leaseExpiresAt: leaseDeadline(leaseSeconds) })
        .where(inArray(tasks.id, claimed.map(task => task.id))).returning()
      const byId = new Map(rows.map(row => [row.id, row]))
      return claimed.map(({ id }) => taskFromRow(byId.get(id)!))
    })
  }

  async renewLease(task: Task, leaseSeconds: number): Promise<boolean> {
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0) throw new Error('Task lease must be positive.')
    const token = getTaskExecutionBinding(task).lease?.token
    if (!token) return false
    const rows = await this.db.update(tasks).set({ leaseExpiresAt: leaseDeadline(leaseSeconds) })
      .where(and(eq(tasks.id, task.id), eq(tasks.accountId, task.accountId), eq(tasks.leaseToken, token),
        inArray(tasks.status, ['preparing', 'queued', 'running']), sql`${tasks.leaseExpiresAt} > clock_timestamp()`,
        or(isNull(tasks.expiresAt), sql`${tasks.expiresAt} > clock_timestamp()`)))
      .returning({ id: tasks.id })
    return rows.length > 0
  }

  async releaseLease(task: Task): Promise<void> {
    const token = getTaskExecutionBinding(task).lease?.token
    if (!token) return
    await this.db.update(tasks).set({ leaseToken: null, leaseExpiresAt: null })
      .where(and(eq(tasks.id, task.id), eq(tasks.accountId, task.accountId), eq(tasks.leaseToken, token)))
  }

  async cancel(id: string, accountId: string): Promise<Task> {
    return this.db.transaction(async tx => {
      const current = await lockTaskForTermination(tx, id, accountId)
      if (terminal(current.status)) {
        if (current.status === 'cancelled') await releaseTaskHoldInTransaction(tx, current)
        return taskFromRow(current)
      }
      const [row] = await tx.update(tasks).set({ status: 'cancelled', leaseToken: null, leaseExpiresAt: null,
        nextRetryAt: null, completedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
        .where(and(eq(tasks.id, id), eq(tasks.accountId, accountId), inArray(tasks.status, ['preparing', 'queued', 'running']))).returning()
      if (!row) throw new TaskExecutionLostError(id)
      await releaseTaskHoldInTransaction(tx, row)
      return taskFromRow(row)
    })
  }

  async create(task: Task, resources: TaskResource[], charge?: import('./tasks.repository').TaskCharge,
    admit?: import('./tasks.repository').TaskAdmission): Promise<TaskCreateResult> {
    if (task.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(task.accountId, task.idempotencyKey)
      if (existing) {
        return { created: false, task: existing }
      }
    }

    const insertedId = await this.db.transaction(async (tx) => {
      // Lock run and account before a task FK can take a conflicting key-share lock.
      const holdId = await admit?.(tx)
      if (holdId) task.cost.billingHoldId = holdId
      const inserted = await tx
        .insert(tasks)
        .values(taskInsertFromTask(task))
        // Deterministic task ids and the account/request index can race independently.
        // Accept either conflict only after matching the persisted request below.
        .onConflictDoNothing()
        .returning({ id: tasks.id })

      if (inserted.length === 0) {
        if (admit && !(await tx.select({ id: tasks.id }).from(tasks)
          .where(and(eq(tasks.id, task.id), eq(tasks.accountId, task.accountId), eq(tasks.idempotencyKey, task.idempotencyKey!))).limit(1)).length) {
          throw new Error('Task identity conflict without a matching request.')
        }
        return undefined
      }
      if (charge) {
        const unit = await charge(tx)
        if (unit) {
          await tx.update(tasks).set({ quotaCharge: unit }).where(eq(tasks.id, task.id))
          task.cost.quota = unit
        }
      }

      if (resources.length > 0) {
        await tx.insert(taskResources).values(resources.map(taskResourceInsertFromResource))
      }
      return inserted[0]?.id
    })

    if (task.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(task.accountId, task.idempotencyKey)
      if (!insertedId && existing) {
        return { created: false, task: existing }
      }
    }

    if (!insertedId) throw new Error('Task identity conflict without a matching request.')
    return { created: true, task }
  }

  async completeWithResources(task: Task, resources: TaskResource[]): Promise<Task> {
    return this.db.transaction(async (tx) => {
      const lockedTask = await lockTaskForCompletion(tx, task)
      if (lockedTask.status === 'succeeded') {
        return taskFromRow(lockedTask)
      }
      if (lockedTask.status === 'failed' || lockedTask.status === 'cancelled') {
        return taskFromRow(lockedTask)
      }
      await assertExecutionInTransaction(tx, task)
      if (task.output) preparePersistedTaskOutput(task.output)
      const persistedResources = await persistTaskResourcesIdempotently(tx, resources)
      const reconciled = reconcileTaskOutputResources(task, persistedResources)
      const completedTask = reconciled.output ? withTaskExecutionBinding({ ...reconciled,
        output: preparePersistedTaskOutput(reconciled.output) }, getTaskExecutionBinding(reconciled)) : reconciled
      const [completed] = await tx
        .update(tasks)
        .set({ ...taskUpdateFromTask(completedTask), leaseToken: null, leaseExpiresAt: null })
        .where(executionPredicate(task)).returning()
      if (!completed) throw new TaskExecutionLostError(task.id)
      await compactSuccessfulProviderReceipt(tx, taskFromRow(completed))
      return taskFromRow(completed)
    })
  }

  async completeWithBillingCapture(input: {
    billing: TaskBillingCaptureInput
    resources: TaskResource[]
    task: Task
  }): Promise<Task> {
    return this.db.transaction(async (tx) => {
      const { billing, resources, task } = input
      const [hold] = await tx
        .select()
        .from(billingHolds)
        .where(eq(billingHolds.id, billing.holdId))
        .for('update')
        .limit(1)
      if (!hold) {
        throw new Error('Billing hold was not found.')
      }
      if (hold.accountId !== task.accountId || hold.sourceId !== task.id) {
        throw new Error('Billing hold does not belong to the task.')
      }
      const lockedTask = await lockTaskForCompletion(tx, task)
      if (lockedTask.status === 'succeeded') {
        return taskFromRow(lockedTask)
      }
      if (lockedTask.status === 'failed' || lockedTask.status === 'cancelled') {
        return taskFromRow(lockedTask)
      }
      await assertExecutionInTransaction(tx, task)
      if (task.output) preparePersistedTaskOutput(task.output)
      const captureAmount = roundAmount(Math.min(billing.actualAmount, Number(hold.originalAmount)))
      const refundAmount = roundAmount(Math.max(0, Number(hold.originalAmount) - captureAmount))
      const timestamp = task.completedAt ?? task.updatedAt
      await settleBillingHoldInTransaction(tx, {
        captureAmount,
        captureTransaction: {
          accountId: hold.accountId,
          amount: 0,
          currency: hold.currency,
          description: billing.description,
          holdId: hold.id,
          id: `billing_txn_${crypto.randomUUID()}`,
          idempotencyKey: `${hold.operationKey}:capture`,
          ...(billing.metadata ? { metadata: billing.metadata } : {}),
          ...(billing.billingMetric ? { billingMetric: billing.billingMetric } : {}),
          ...(billing.model ? { model: billing.model } : {}),
          ...(billing.provider ? { provider: billing.provider } : {}),
          sourceId: hold.sourceId,
          sourceType: hold.sourceType,
          ...(billing.taskKind ? { taskKind: billing.taskKind } : {}),
          timestamp,
          type: 'task_capture',
        },
        holdId: hold.id,
        ...(refundAmount > 0
          ? {
            refundTransaction: {
              accountId: hold.accountId,
              amount: refundAmount,
              currency: hold.currency,
              description: `${billing.description} refund`,
              holdId: hold.id,
              id: `billing_txn_${crypto.randomUUID()}`,
              idempotencyKey: `${hold.operationKey}:refund:${refundAmount}`,
              metadata: {
                ...(billing.metadata ?? {}),
                originalAmount: Number(hold.originalAmount),
                refundAmount,
              },
              ...(billing.billingMetric ? { billingMetric: billing.billingMetric } : {}),
              ...(billing.model ? { model: billing.model } : {}),
              ...(billing.provider ? { provider: billing.provider } : {}),
              sourceId: hold.sourceId,
              sourceType: hold.sourceType,
              ...(billing.taskKind ? { taskKind: billing.taskKind } : {}),
              timestamp,
              type: 'task_refund',
            },
          }
          : {}),
        refundedAmount: refundAmount,
        status: 'captured',
        timestamp,
      }, {
        validateHold: (hold) => {
          if (hold.accountId !== task.accountId || hold.sourceId !== task.id) {
            throw new Error('Billing hold does not belong to the task.')
          }
        },
      })

      await assertExecutionInTransaction(tx, task)
      const persistedResources = await persistTaskResourcesIdempotently(tx, resources)
      const reconciled = reconcileTaskOutputResources(task, persistedResources)
      const completedTask = reconciled.output ? withTaskExecutionBinding({ ...reconciled,
        output: preparePersistedTaskOutput(reconciled.output) }, getTaskExecutionBinding(reconciled)) : reconciled
      const [completed] = await tx
        .update(tasks)
        .set({ ...taskUpdateFromTask(completedTask), leaseToken: null, leaseExpiresAt: null })
        .where(executionPredicate(task)).returning()
      if (!completed) throw new TaskExecutionLostError(task.id)
      await compactSuccessfulProviderReceipt(tx, taskFromRow(completed))
      return taskFromRow(completed)
    })
  }

  async findById(id: string): Promise<Task | undefined> {
    const [row] = await this.db.select().from(tasks).where(eq(tasks.id, id)).limit(1)
    return row ? taskFromRow(row) : undefined
  }

  async findByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<Task | undefined> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.accountId, accountId), eq(tasks.idempotencyKey, idempotencyKey)))
      .limit(1)
    return row ? taskFromRow(row) : undefined
  }

  async list(input: ListTasksInput): Promise<ListTasksResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const predicates = [
      eq(tasks.accountId, input.accountId),
      ...(cursor
        ? [
            cursor.id
              ? or(
                  lt(tasks.createdAt, cursor.createdAt),
                  and(eq(tasks.createdAt, cursor.createdAt), lt(tasks.id, cursor.id)),
                )
              : lt(tasks.createdAt, cursor.createdAt),
          ]
        : []),
      ...(input.kind ? [eq(tasks.kind, input.kind)] : []),
      ...(input.status ? [eq(tasks.status, input.status)] : []),
      ...(input.provider ? [eq(tasks.provider, input.provider)] : []),
      ...(input.model ? [eq(tasks.model, input.model)] : []),
    ]
    const rows = await this.db
      .select()
      .from(tasks)
      .where(and(...predicates))
      .orderBy(desc(tasks.createdAt), desc(tasks.id))
      .limit(input.limit + 1)
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map(taskFromRow),
      ...(rows.length > input.limit && last ? { nextCursor: cursorFromTask(last) } : {}),
    }
  }

  async listResources(taskId: string): Promise<TaskResource[]> {
    const rows = await this.db.select().from(taskResources).where(eq(taskResources.taskId, taskId))
    return rows.map(taskResourceFromRow)
  }

  async update(task: Task): Promise<Task> {
    if (task.status === 'failed' || task.status === 'cancelled') {
      return this.db.transaction(async tx => {
        const current = await lockTaskForTermination(tx, task.id, task.accountId)
        if ((task.cost.billingHoldId ?? null) !== current.billingHoldId) throw new Error('Task billing identity changed during termination.')
        const [row] = await tx.update(tasks).set({ ...taskUpdateFromTask(task), leaseToken: null, leaseExpiresAt: null })
          .where(executionPredicate(task)).returning()
        if (!row) throw new TaskExecutionLostError(task.id)
        await releaseTaskHoldInTransaction(tx, row)
        return taskFromRow(row)
      })
    }
    const [row] = await this.db.update(tasks).set({ ...taskUpdateFromTask(task),
      ...(terminal(task.status) ? { leaseToken: null, leaseExpiresAt: null } : {}),
    }).where(executionPredicate(task)).returning()
    if (!row) throw new TaskExecutionLostError(task.id)
    return taskFromRow(row)
  }

  async appendResources(taskId: string, resources: TaskResource[]): Promise<void> {
    if (resources.length === 0) {
      return
    }

    await this.db.transaction(async (tx) => {
      if (resources.some((resource) => resource.taskId !== taskId)) {
        throw new Error('Task resource does not belong to the requested task.')
      }
      await persistTaskResourcesIdempotently(tx, resources)
    })
  }
}
