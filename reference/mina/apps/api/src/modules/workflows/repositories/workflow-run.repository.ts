import type { LocalizedErrorDetails } from '@mina/contracts/schemas/api-error'
import type { TaskStatus } from '@mina/contracts/modules/tasks'
import type { WorkflowRun } from '@mina/contracts/modules/workflows'

import type {
  ClaimedWorkflowRun,
  WorkflowRunNodeDependency,
  WorkflowRunRecord,
  WorkflowRunSnapshot,
} from './workflow-types'

export interface CreateRunWithSnapshotInput {
  /** A manual whole-section run can drop fulfilled nodes. Explicit targets and approved quotes stay fixed. */
  assetSectionRuntime?: ReadonlyMap<string, TaskStatus>
  dependencies: WorkflowRunNodeDependency[]
  executableNodeIds: string[]
  /** By node id: authored inputs, updated when a section substitutes an actual library image. */
  inputDigests?: Record<string, string>
  run: WorkflowRunRecord
  snapshotEdges: WorkflowRun['snapshotEdges']
  snapshotNodes: WorkflowRun['snapshotNodes']
}

export interface ClaimWorkflowRunsInput {
  instanceId: string
  leaseSeconds: number
  limit: number
}

export interface ClaimWorkflowRunByIdInput {
  instanceId: string
  leaseSeconds: number
  runId: string
}

export interface ListWorkflowRunsInput {
  cursor?: string
  limit?: number
  workflowId?: string
}

export interface ListWorkflowRunsResult {
  items: WorkflowRun[]
  nextCursor?: string
}

export interface WorkflowRunAccessFacts {
  accountId: string
  workflowId: string
}

export interface ReleaseWorkflowRunLeaseInput {
  leaseToken: string
  nextReconcileAt?: string
  runId: string
}

export interface MarkRunTerminalInput {
  leaseToken?: string
  runId: string
  timestamp: string
}

export interface MarkRunFailedInput extends MarkRunTerminalInput {
  error: LocalizedErrorDetails
}

export interface WorkflowRunRepository {
  cancelRun(runId: string, timestamp: string): Promise<WorkflowRunRecord | undefined>
  claimRunById(input: ClaimWorkflowRunByIdInput): Promise<ClaimedWorkflowRun | undefined>
  claimRunningRuns(input: ClaimWorkflowRunsInput): Promise<ClaimedWorkflowRun[]>
  createRunWithSnapshot(input: CreateRunWithSnapshotInput): Promise<WorkflowRun>
  /** Restricted callers atomically insert the snapshot and their receipt. */
  insertPrepared?(input: CreateRunWithSnapshotInput, tx: import('../../../db/client').MinaDbTransaction,
    verifyRuntime?: () => Promise<void>): Promise<string>
  costReceipt?(accountId: string, workflowId: string, runId: string): Promise<{ spent: number; evidence: unknown } | undefined>
  findRunById(id: string): Promise<WorkflowRun | undefined>
  findRunByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<WorkflowRun | undefined>
  findRunsByIdempotencyPrefix(accountId: string, workflowId: string, prefix: string): Promise<WorkflowRun[]>
  findRunAccessFacts(runId: string): Promise<WorkflowRunAccessFacts | undefined>
  getSnapshot(runId: string): Promise<WorkflowRunSnapshot | undefined>
  listRuns(input?: ListWorkflowRunsInput): Promise<ListWorkflowRunsResult>
  markRunCancelled(input: MarkRunTerminalInput): Promise<WorkflowRunRecord | undefined>
  markRunFailed(input: MarkRunFailedInput): Promise<WorkflowRunRecord | undefined>
  markRunSucceeded(input: MarkRunTerminalInput): Promise<WorkflowRunRecord | undefined>
  releaseRunLease(input: ReleaseWorkflowRunLeaseInput): Promise<void>
}
