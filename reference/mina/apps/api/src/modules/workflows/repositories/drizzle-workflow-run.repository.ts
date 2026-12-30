import { prepareStoryAssetImageSync } from '../../story-assets/story-asset-image-sync.store'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { WorkflowRun, WorkflowRunNodeState } from '@mina/contracts/modules/workflows'
import type { LocalizedErrorDetails } from '@mina/contracts/schemas/api-error'
import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'

import { HttpError } from '../../../lib/http/http-error'
import { taskIdForCreateInput } from '../../tasks/task-identity'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import {
  billingHolds, tasks, taskResources, workflowYjsSnapshots, workflowYjsUpdates,
  workflowRunEdges,
  workflowRunNodeDependencies,
  workflowRunNodeStates,
  workflowRunNodes,
  workflowRuns,
} from '../../../db/schema'
import {
  workflowEdgeFromSnapshotRow,
  workflowEdgeSnapshotRows,
  workflowNodeFromSnapshotRow,
  workflowNodeSnapshotRows,
} from './workflow-snapshot-mappers'
import { toDate, toIso, workflowRunDto } from './workflow-mappers'
import type {
  ClaimWorkflowRunByIdInput,
  ClaimWorkflowRunsInput,
  CreateRunWithSnapshotInput,
  ListWorkflowRunsInput,
  ListWorkflowRunsResult,
  MarkRunFailedInput,
  MarkRunTerminalInput,
  ReleaseWorkflowRunLeaseInput,
  WorkflowRunRepository,
} from './workflow-run.repository'
import type {
  ClaimedWorkflowRun,
  WorkflowRunNodeDependency,
  WorkflowRunRecord,
  WorkflowRunSnapshot,
} from './workflow-types'

type WorkflowRunRow = typeof workflowRuns.$inferSelect
type WorkflowRunNodeRow = typeof workflowRunNodes.$inferSelect
type WorkflowRunEdgeRow = typeof workflowRunEdges.$inferSelect
type WorkflowRunNodeStateRow = typeof workflowRunNodeStates.$inferSelect

const cursorSeparator = '|'

const cursorFromRunRow = (row: Pick<WorkflowRunRow, 'createdAt' | 'id'>): string =>
  `${toIso(row.createdAt)}${cursorSeparator}${row.id}`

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

const runErrorFromRow = (row: WorkflowRunRow): LocalizedErrorDetails | undefined => {
  if (row.errorCode) {
    return {
      code: row.errorCode,
      message: row.error ?? row.errorDebugMessage ?? 'Workflow run failed.',
      ...(row.errorMessageKey ? { messageKey: row.errorMessageKey } : {}),
      ...(row.errorParams ? { params: row.errorParams } : {}),
      ...(row.errorDebugMessage ? { debugMessage: row.errorDebugMessage } : {}),
    }
  }

  return row.error
    ? {
        code: 'WORKFLOW_RUN_FAILED',
        message: row.error,
        debugMessage: row.error,
      }
    : undefined
}

const runRecordFromRow = (row: WorkflowRunRow): WorkflowRunRecord => {
  const error = runErrorFromRow(row)
  return {
    id: row.id,
    ...(row.executionConstraints != null ? { executionConstraints: row.executionConstraints as NonNullable<WorkflowRunRecord['executionConstraints']> } : {}),
    ...(row.idempotencyKey ? { idempotencyKey: row.idempotencyKey } : {}),
    workflowId: row.workflowId,
    accountId: row.accountId,
    workflowVersion: row.workflowVersion,
    runMode: row.runMode,
    selectedNodeId: row.selectedNodeId,
    ...(row.scopeGroupNodeId ? { scopeGroupNodeId: row.scopeGroupNodeId } : {}),
    status: row.status,
    ...(error ? { error } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    ...(row.startedAt ? { startedAt: toIso(row.startedAt) } : {}),
    ...(row.completedAt ? { completedAt: toIso(row.completedAt) } : {}),
  }
}

export const workflowRunNodeFromRow = (row: WorkflowRunNodeRow): WorkflowCanvasNode =>
  workflowNodeFromSnapshotRow(row)

export const workflowRunEdgeFromRow = (row: WorkflowRunEdgeRow): WorkflowCanvasEdge =>
  workflowEdgeFromSnapshotRow(row)

export const workflowRunNodeStateFromRow = (row: WorkflowRunNodeStateRow): WorkflowRunNodeState => ({
  status: row.status,
  ...(row.taskId ? { taskId: row.taskId } : {}),
  ...(row.inputDigest ? { inputDigest: row.inputDigest } : {}),
  ...(row.output ? { output: row.output } : {}),
  ...(row.errorCode
    ? {
        error: {
          code: row.errorCode,
          message: row.error ?? row.errorDebugMessage ?? 'Workflow node execution failed.',
          ...(row.errorMessageKey ? { messageKey: row.errorMessageKey } : {}),
          ...(row.errorParams ? { params: row.errorParams } : {}),
          ...(row.errorDebugMessage ? { debugMessage: row.errorDebugMessage } : {}),
        },
      }
    : row.error
      ? { error: { code: 'WORKFLOW_NODE_FAILED', message: row.error, debugMessage: row.error } }
      : {}),
  ...(row.startedAt ? { startedAt: toIso(row.startedAt) } : {}),
  ...(row.completedAt ? { completedAt: toIso(row.completedAt) } : {}),
})

const dependencyRows = (
  dependencies: WorkflowRunNodeDependency[],
): Array<typeof workflowRunNodeDependencies.$inferInsert> =>
  dependencies.map((dependency) => ({
    workflowRunId: dependency.workflowRunId,
    nodeId: dependency.nodeId,
    dependsOnNodeId: dependency.dependsOnNodeId,
  }))

const nodeSnapshotRows = (
  workflowRunId: string,
  nodes: WorkflowCanvasNode[],
  timestamp: string,
): Array<typeof workflowRunNodes.$inferInsert> =>
  workflowNodeSnapshotRows(workflowRunId, nodes, timestamp)

const edgeSnapshotRows = (
  workflowRunId: string,
  edges: WorkflowCanvasEdge[],
  timestamp: string,
): Array<typeof workflowRunEdges.$inferInsert> =>
  workflowEdgeSnapshotRows(workflowRunId, edges, timestamp)

export class DrizzleWorkflowRunRepository implements WorkflowRunRepository {
  constructor(private readonly db: MinaDbClient) {}

  async cancelRun(runId: string, timestamp: string): Promise<WorkflowRunRecord | undefined> {
    const [row] = await this.db
      .update(workflowRuns)
      .set({
        status: 'cancelled',
        completedAt: new Date(timestamp),
        updatedAt: new Date(timestamp),
      })
      .where(and(eq(workflowRuns.id, runId), inArray(workflowRuns.status, ['queued', 'running'])))
      .returning()
    return row ? runRecordFromRow(row) : undefined
  }

  async claimRunById(input: ClaimWorkflowRunByIdInput): Promise<ClaimedWorkflowRun | undefined> {
    const now = new Date()
    const leaseUntil = new Date(now.getTime() + input.leaseSeconds * 1000)
    const leaseToken = `lease_${crypto.randomUUID()}`
    const [claimed] = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.id, input.runId),
            eq(workflowRuns.status, 'running'),
            or(isNull(workflowRuns.leaseUntil), lte(workflowRuns.leaseUntil, now)),
          ),
        )
        .limit(1)
        .for('update', { skipLocked: true })

      if (!row) {
        return []
      }

      return tx
        .update(workflowRuns)
        .set({
          leasedBy: input.instanceId,
          leaseToken,
          leaseUntil,
          updatedAt: now,
        })
        .where(eq(workflowRuns.id, input.runId))
        .returning()
    })

    return claimed
      ? {
          ...runRecordFromRow(claimed),
          leaseToken,
        }
      : undefined
  }

  async claimRunningRuns(input: ClaimWorkflowRunsInput): Promise<ClaimedWorkflowRun[]> {
    const now = new Date()
    const leaseUntil = new Date(now.getTime() + input.leaseSeconds * 1000)
    const claimed = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(workflowRuns)
        .where(
          and(
            eq(workflowRuns.status, 'running'),
            or(isNull(workflowRuns.nextReconcileAt), lte(workflowRuns.nextReconcileAt, now)),
            or(isNull(workflowRuns.leaseUntil), lte(workflowRuns.leaseUntil, now)),
          ),
        )
        .orderBy(asc(workflowRuns.updatedAt))
        .limit(input.limit)
        .for('update', { skipLocked: true })

      if (rows.length === 0) {
        return []
      }

      const tokens = new Map(rows.map((row) => [row.id, `lease_${crypto.randomUUID()}`]))
      for (const row of rows) {
        await tx
          .update(workflowRuns)
          .set({
            leasedBy: input.instanceId,
            leaseToken: tokens.get(row.id),
            leaseUntil,
            updatedAt: now,
          })
          .where(eq(workflowRuns.id, row.id))
      }

      return rows.map((row) => ({
        ...row,
        updatedAt: now,
        leasedBy: input.instanceId,
        leaseToken: tokens.get(row.id) ?? '',
        leaseUntil,
      }))
    })

    return claimed.map((row) => ({
      ...runRecordFromRow(row),
      leaseToken: row.leaseToken ?? '',
    }))
  }

  private async writeSnapshot(input: CreateRunWithSnapshotInput, tx: MinaDbTransaction) {
      const [inserted] = await tx.insert(workflowRuns).values({
        id: input.run.id,
        workflowId: input.run.workflowId,
        accountId: input.run.accountId,
        workflowVersion: input.run.workflowVersion,
        runMode: input.run.runMode,
        selectedNodeId: input.run.selectedNodeId,
        idempotencyKey: input.run.idempotencyKey ?? null,
        scopeGroupNodeId: input.run.scopeGroupNodeId ?? null,
        status: input.run.status,
        error: input.run.error?.message ?? null,
        errorCode: input.run.error?.code ?? null,
        errorMessageKey: input.run.error?.messageKey ?? null,
        errorParams: input.run.error?.params ?? null,
        errorDebugMessage: input.run.error?.debugMessage ?? null,
        executionConstraints: input.run.executionConstraints ?? null,
        nextReconcileAt: input.run.executionConstraints ? new Date(input.run.createdAt) : null,
        leaseUntil: null,
        leasedBy: null,
        leaseToken: null,
        startedAt: toDate(input.run.startedAt),
        completedAt: toDate(input.run.completedAt),
        createdAt: new Date(input.run.createdAt),
        updatedAt: new Date(input.run.updatedAt),
      }).onConflictDoNothing({ target: [workflowRuns.accountId, workflowRuns.idempotencyKey] }).returning({ id: workflowRuns.id })
      if (!inserted) return false

      input = await prepareStoryAssetImageSync(tx, input)

      const nodes = nodeSnapshotRows(input.run.id, input.snapshotNodes, input.run.createdAt)
      if (nodes.length > 0) {
        await tx.insert(workflowRunNodes).values(nodes)
      }
      const edges = edgeSnapshotRows(input.run.id, input.snapshotEdges, input.run.createdAt)
      if (edges.length > 0) {
        await tx.insert(workflowRunEdges).values(edges)
      }
      if (input.executableNodeIds.length > 0) {
        await tx.insert(workflowRunNodeStates).values(
          input.executableNodeIds.map((nodeId) => ({
            workflowRunId: input.run.id,
            nodeId,
            status: 'pending' as const,
            taskId: null,
            inputDigest: input.inputDigests?.[nodeId] ?? null,
            output: null,
            error: null,
            errorCode: null,
            errorMessageKey: null,
            errorParams: null,
            errorDebugMessage: null,
            startedAt: null,
            completedAt: null,
            updatedAt: new Date(input.run.createdAt),
          })),
        )
      }
      const dependencies = dependencyRows(input.dependencies)
      if (dependencies.length > 0) {
        await tx.insert(workflowRunNodeDependencies).values(dependencies)
      }
      return true
  }

  /** The same row guards collaborative appends, compaction and admission. */
  async insertPrepared(input: CreateRunWithSnapshotInput, tx: MinaDbTransaction, verifyRuntime?: () => Promise<void>) {
    const { run } = input
    if (!run.executionConstraints || !run.idempotencyKey) throw new Error('A prepared run needs internal constraints and an admission key.')
    const [snapshot] = await tx.select({ version: workflowYjsSnapshots.version }).from(workflowYjsSnapshots)
      .where(eq(workflowYjsSnapshots.workflowId, run.workflowId)).limit(1).for('update')
    const [pending] = await tx.select({ id: workflowYjsUpdates.id }).from(workflowYjsUpdates)
      .where(eq(workflowYjsUpdates.workflowId, run.workflowId)).limit(1)
    if (!snapshot || snapshot.version !== run.workflowVersion || pending) {
      throw new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', 'The canvas changed during run preparation.')
    }
    // A different proposal may have been accepted since selection, with no task link yet.
    // Serialize the overlap check with other admissions and allow same-key recovery.
    const [prior] = await tx.select().from(workflowRuns)
      .where(and(eq(workflowRuns.accountId, run.accountId), eq(workflowRuns.idempotencyKey, run.idempotencyKey))).limit(1)
    if (prior && prior.workflowId === run.workflowId && prior.selectedNodeId === run.selectedNodeId
      && runRecordFromRow(prior).executionConstraints?.semanticHash === run.executionConstraints.semanticHash) return prior.id
    if (!prior) {
      const [busy] = await tx.select({ id: workflowRuns.id }).from(workflowRuns)
        .innerJoin(workflowRunNodeStates, eq(workflowRunNodeStates.workflowRunId, workflowRuns.id))
        .where(and(eq(workflowRuns.workflowId, run.workflowId), eq(workflowRuns.status, 'running'),
          inArray(workflowRunNodeStates.nodeId, input.executableNodeIds),
          inArray(workflowRunNodeStates.status, ['pending', 'running']))).limit(1)
      if (busy) throw new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', 'A selected node is already running.')
      await verifyRuntime?.()
      if (await this.writeSnapshot(input, tx)) return run.id
    }
    throw new HttpError(409, 'WORKFLOW_RUN_IDEMPOTENCY_CONFLICT', 'The admission key has different inputs.')
  }

  /** Read only the current run's task keys. Asset reuse never inherits a past task's charge. */
  async costReceipt(accountId: string, workflowId: string, runId: string) {
    const [run] = await this.db.select().from(workflowRuns).where(and(eq(workflowRuns.id, runId),
      eq(workflowRuns.accountId, accountId), eq(workflowRuns.workflowId, workflowId))).limit(1)
    if (!run || !['succeeded', 'failed', 'cancelled'].includes(run.status)) return undefined
    const constraints = runRecordFromRow(run).executionConstraints
    if (!constraints || constraints.version !== 1) return undefined
    const limits = new Map(Object.entries(constraints.nodes).map(([node, terms]) => [
      taskIdForCreateInput(accountId, `workflow_run:${runId}:node:${node}`), terms.credits,
    ]))
    const ids = [...limits.keys()]
    if (!ids.length) return undefined
    const [charges, states, owned, inputs] = await Promise.all([
      this.db.select({ id: billingHolds.id, taskId: billingHolds.sourceId, amount: billingHolds.capturedAmount, status: billingHolds.status })
        .from(billingHolds).where(and(eq(billingHolds.accountId, accountId), eq(billingHolds.sourceType, 'task'), inArray(billingHolds.sourceId, ids))),
      this.db.select({ taskId: workflowRunNodeStates.taskId, nodeId: workflowRunNodeStates.nodeId, status: workflowRunNodeStates.status })
        .from(workflowRunNodeStates).where(eq(workflowRunNodeStates.workflowRunId, runId)),
      this.db.select({ id: tasks.id, status: tasks.status, holdId: tasks.billingHoldId, estimatedCost: tasks.estimatedCost })
        .from(tasks).where(and(eq(tasks.accountId, accountId), inArray(tasks.id, ids))),
      this.db.select({ taskId: taskResources.taskId, slot: taskResources.slot, mediaId: taskResources.mediaObjectId,
        source: taskResources.source }).from(taskResources)
        .where(and(eq(taskResources.accountId, accountId), inArray(taskResources.taskId, ids), eq(taskResources.direction, 'input')))
        .orderBy(taskResources.taskId, taskResources.slot, taskResources.slotOrder),
    ])
    if (charges.some(item => !['captured', 'released'].includes(item.status))
      || owned.some(item => !['succeeded', 'failed', 'cancelled'].includes(item.status)
        || Number(item.estimatedCost) > 0 && !charges.some(hold => hold.id === item.holdId))
      || states.some(row => row.taskId && ids.includes(row.taskId) && !owned.some(item => item.id === row.taskId))) return undefined
    // Each node owns its own ceiling; a cheaper sibling cannot cover an inconsistent receipt.
    let total = 0
    for (const [id, limit] of limits) {
      const paid = charges.filter(charge => charge.taskId === id)
      const amount = Math.round(Number(paid[0]?.amount ?? 0) * 1_000_000)
      if (paid.length > 1 || !Number.isSafeInteger(amount) || amount < 0 || !Number.isFinite(limit)
        || amount > Math.round(limit * 1_000_000) || (amount > 0 && !owned.some(task => task.id === id && task.holdId === paid[0]?.id))) return undefined
      total += amount
    }
    // Copy only durable identifiers, never URLs, prompts, raw resource metadata or credentials.
    const sources = inputs.flatMap(({ taskId, slot, mediaId, source }) =>
      source && (source.type === 'workflow_current_media' || source.type === 'workflow_run_output')
        && source.workflowId === workflowId && typeof source.nodeId === 'string' && typeof source.taskId === 'string'
        ? [{ taskId, slot, mediaId, nodeId: source.nodeId, sourceTaskId: source.taskId,
          ...(typeof source.outputResourceId === 'string' ? { resourceId: source.outputResourceId } : {}) }] : [])
    return { spent: total / 1_000_000, evidence: { runId, charges, sources,
      tasks: states.map(row => ({ ...row, reused: Boolean(row.taskId && !limits.has(row.taskId)) })) } }
  }

  async createRunWithSnapshot(input: CreateRunWithSnapshotInput): Promise<WorkflowRun> {
    const created = await this.db.transaction(tx => this.writeSnapshot(input, tx))
    if (!created) {
      const existing = input.run.idempotencyKey
        ? await this.findRunByIdempotencyKey(input.run.accountId, input.run.idempotencyKey)
        : undefined
      if (existing && existing.workflowId === input.run.workflowId && existing.selectedNodeId === input.run.selectedNodeId &&
        (input.assetSectionRuntime || JSON.stringify(Object.keys(existing.nodeStates).sort()) === JSON.stringify([...input.executableNodeIds].sort()))) return existing
      if (existing) throw new HttpError(409, 'WORKFLOW_RUN_IDEMPOTENCY_CONFLICT', 'The request already names a different workflow run.')
      throw new Error('Workflow run conflicts with an existing record.')
    }

    const run = await this.findRunById(input.run.id)
    if (!run) {
      throw new Error('Workflow run was not persisted.')
    }
    return run
  }

  async findRunById(id: string): Promise<WorkflowRun | undefined> {
    const snapshot = await this.getSnapshot(id)
    if (!snapshot) {
      return undefined
    }
    const states = await this.readNodeStates(id)
    return workflowRunDto({
      run: snapshot.run,
      snapshotNodes: snapshot.nodes,
      snapshotEdges: snapshot.edges,
      nodeStates: states,
    })
  }

  async findRunByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<WorkflowRun | undefined> {
    const [row] = await this.db.select({ id: workflowRuns.id }).from(workflowRuns)
      .where(and(eq(workflowRuns.accountId, accountId), eq(workflowRuns.idempotencyKey, idempotencyKey))).limit(1)
    return row ? this.findRunById(row.id) : undefined
  }

  async findRunsByIdempotencyPrefix(accountId: string, workflowId: string, prefix: string): Promise<WorkflowRun[]> {
    const delimitedPrefix = `${prefix}:`
    const rows = await this.db.select({ id: workflowRuns.id }).from(workflowRuns)
      .where(and(eq(workflowRuns.accountId, accountId), eq(workflowRuns.workflowId, workflowId), sql`left(${workflowRuns.idempotencyKey}, ${delimitedPrefix.length}) = ${delimitedPrefix}`))
      .orderBy(asc(workflowRuns.createdAt))
    const runs = await Promise.all(rows.map(row => this.findRunById(row.id)))
    return runs.flatMap(run => run ? [run] : [])
  }

  async findRunAccessFacts(runId: string): Promise<{ accountId: string; workflowId: string } | undefined> {
    const [row] = await this.db
      .select({ accountId: workflowRuns.accountId, workflowId: workflowRuns.workflowId })
      .from(workflowRuns)
      .where(eq(workflowRuns.id, runId))
      .limit(1)
    return row
  }

  async getSnapshot(runId: string): Promise<WorkflowRunSnapshot | undefined> {
    const [runRow] = await this.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1)
    if (!runRow) {
      return undefined
    }
    const [nodes, edges, dependencies] = await Promise.all([
      this.db
        .select()
        .from(workflowRunNodes)
        .where(eq(workflowRunNodes.workflowRunId, runId))
        .orderBy(asc(workflowRunNodes.sortOrder)),
      this.db
        .select()
        .from(workflowRunEdges)
        .where(eq(workflowRunEdges.workflowRunId, runId))
        .orderBy(asc(workflowRunEdges.sortOrder)),
      this.db.select().from(workflowRunNodeDependencies).where(eq(workflowRunNodeDependencies.workflowRunId, runId)),
    ])
    const stateRows = await this.db
      .select({ nodeId: workflowRunNodeStates.nodeId })
      .from(workflowRunNodeStates)
      .where(eq(workflowRunNodeStates.workflowRunId, runId))

    return {
      run: runRecordFromRow(runRow),
      nodes: nodes.map(workflowRunNodeFromRow),
      edges: edges.map(workflowRunEdgeFromRow),
      executableNodeIds: stateRows.map((row) => row.nodeId),
      dependencies: dependencies.map((row) => ({
        workflowRunId: row.workflowRunId,
        nodeId: row.nodeId,
        dependsOnNodeId: row.dependsOnNodeId,
      })),
    }
  }

  async listRuns(input: ListWorkflowRunsInput = {}): Promise<ListWorkflowRunsResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const predicates = [
      ...(input.workflowId ? [eq(workflowRuns.workflowId, input.workflowId)] : []),
      ...(cursor
        ? [
            cursor.id
              ? or(
                  lt(workflowRuns.createdAt, cursor.createdAt),
                  and(eq(workflowRuns.createdAt, cursor.createdAt), lt(workflowRuns.id, cursor.id)),
                )
              : lt(workflowRuns.createdAt, cursor.createdAt),
          ]
        : []),
    ]
    const baseQuery = this.db
      .select()
      .from(workflowRuns)
      .where(predicates.length > 0 ? and(...predicates) : undefined)
      .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
    const rows = input.limit ? await baseQuery.limit(input.limit + 1) : await baseQuery
    const page = input.limit ? rows.slice(0, input.limit) : rows

    const runs: WorkflowRun[] = []
    for (const row of page) {
      const run = await this.findRunById(row.id)
      if (run) {
        runs.push(run)
      }
    }
    const last = page.at(-1)
    return {
      items: runs,
      ...(input.limit && rows.length > input.limit && last ? { nextCursor: cursorFromRunRow(last) } : {}),
    }
  }

  async markRunCancelled(input: MarkRunTerminalInput): Promise<WorkflowRunRecord | undefined> {
    return this.markTerminal(input, 'cancelled')
  }

  async markRunFailed(input: MarkRunFailedInput): Promise<WorkflowRunRecord | undefined> {
    return this.markTerminal(input, 'failed', input.error)
  }

  async markRunSucceeded(input: MarkRunTerminalInput): Promise<WorkflowRunRecord | undefined> {
    return this.markTerminal(input, 'succeeded')
  }

  async releaseRunLease(input: ReleaseWorkflowRunLeaseInput): Promise<void> {
    await this.db
      .update(workflowRuns)
      .set({
        leasedBy: null,
        leaseToken: null,
        leaseUntil: null,
        nextReconcileAt: toDate(input.nextReconcileAt),
        updatedAt: new Date(),
      })
      .where(and(eq(workflowRuns.id, input.runId), eq(workflowRuns.leaseToken, input.leaseToken)))
  }

  private async markTerminal(
    input: MarkRunTerminalInput,
    status: WorkflowRunRecord['status'],
    error?: LocalizedErrorDetails,
  ): Promise<WorkflowRunRecord | undefined> {
    const leasePredicate = input.leaseToken ? eq(workflowRuns.leaseToken, input.leaseToken) : sql`true`
    const [row] = await this.db
      .update(workflowRuns)
      .set({
        status,
        error: error?.message ?? null,
        errorCode: error?.code ?? null,
        errorMessageKey: error?.messageKey ?? null,
        errorParams: error?.params ?? null,
        errorDebugMessage: error?.debugMessage ?? null,
        completedAt: new Date(input.timestamp),
        updatedAt: new Date(input.timestamp),
      })
      .where(and(eq(workflowRuns.id, input.runId), eq(workflowRuns.status, 'running'), leasePredicate))
      .returning()
    return row ? runRecordFromRow(row) : undefined
  }

  private async readNodeStates(workflowRunId: string): Promise<Record<string, WorkflowRunNodeState>> {
    const rows = await this.db
      .select()
      .from(workflowRunNodeStates)
      .where(eq(workflowRunNodeStates.workflowRunId, workflowRunId))
    return Object.fromEntries(rows.map((row) => [row.nodeId, workflowRunNodeStateFromRow(row)]))
  }
}
