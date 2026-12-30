import type { BillingTransactionMetadata } from '@mina/contracts/modules/billing'
import type { NodeExecutionOutput, Task, TaskKind, TaskResource, TaskStatus } from '@mina/contracts/modules/tasks'
import type { TaskProviderReceipt, TaskProviderResult } from './provider-receipt'

export interface TaskCreateResult {
  created: boolean
  task: Task
}

export interface ListTasksInput {
  accountId: string
  cursor?: string
  kind?: TaskKind
  limit: number
  model?: string
  provider?: string
  status?: TaskStatus
}

export interface ListTasksResult {
  items: Task[]
  nextCursor?: string
}

export interface TaskBillingCaptureInput {
  actualAmount: number
  billingMetric?: string
  description: string
  holdId: string
  metadata?: BillingTransactionMetadata
  model?: string
  provider?: string
  taskKind?: string
}

/** Verify the live run and reserve its credits in the same transaction as the task. */
export type TaskAdmission = (tx: import('../../db/client').MinaDbTransaction) => Promise<string | undefined>
export type TaskCharge = (tx: import('../../db/client').MinaDbTransaction) => Promise<Task['cost']['quota']>

export interface TaskRepository {
  readonly chargesQuotaAtomically?: boolean
  /** Production repositories settle failure/cancellation in the task status transaction. */
  readonly releasesBillingHoldsAtomically?: boolean
  assertExecution(task: Task): Promise<void>
  beginProviderSubmission(task: Task): Promise<{ created: boolean; receipt: TaskProviderReceipt }>
  findProviderReceipt(task: Task): Promise<TaskProviderReceipt | undefined>
  recordProviderResult(task: Task, submissionToken: string, result: TaskProviderResult): Promise<TaskProviderReceipt>
  markProviderSubmissionUnknown(task: Task, submissionToken: string): Promise<void>
  saveProviderOutput(task: Task, stage: 'finalizedOutput' | 'processedOutput', output: NodeExecutionOutput): Promise<void>
  appendResources?(taskId: string, resources: TaskResource[]): Promise<void>
  cancel(id: string, accountId: string): Promise<Task>
  claimQueuedTask(id: string, leaseSeconds: number): Promise<Task | undefined>
  /** Real-person tasks waiting for their media to be registered. */
  claimPreparingTasks(limit: number, leaseSeconds: number, changed?: readonly string[]): Promise<Task[]>
  claimExpiredRunningTasks(limit: number, leaseSeconds: number): Promise<Task[]>
  claimQueuedTasksForStart(limit: number, leaseSeconds: number): Promise<Task[]>
  claimRunningAsyncTasksForPolling(limit: number, leaseSeconds: number): Promise<Task[]>
  completeWithBillingCapture?(input: {
    billing: TaskBillingCaptureInput
    resources: TaskResource[]
    task: Task
  }): Promise<Task>
  completeWithResources?(task: Task, resources: TaskResource[]): Promise<Task>
  create(task: Task, resources: TaskResource[], charge?: TaskCharge, admit?: TaskAdmission): Promise<TaskCreateResult>
  findById(id: string): Promise<Task | undefined>
  findByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<Task | undefined>
  list(input: ListTasksInput): Promise<ListTasksResult>
  listResources(taskId: string): Promise<TaskResource[]>
  releaseLease(task: Task): Promise<void>
  renewLease(task: Task, leaseSeconds: number): Promise<boolean>
  /** Requires the private execution token and observed status carried by a claimed task. */
  update(task: Task): Promise<Task>
}
