import type { Task, TaskStatus } from '@mina/contracts/modules/tasks'

export interface WorkflowNodeTaskLink {
  nodeId: string
  taskId: string
  workflowId: string
  workflowRunId: string
}

/** `inputDigest` is the run's digest of the node inputs; absent for runs created before it existed. */
export interface WorkflowNodeRuntimeRow {
  inputDigest?: string
  latestTaskId: string
  /**
   * The node's latest task that succeeded, when the latest one did not (failed, cancelled or still
   * running). An unpinned node follows it as "latest" for what a run reads (docs/design/agent-plaza/37 §1).
   */
  latestSucceededTaskId?: string
  latestTaskCreatedAt: string
  nodeId: string
  status: TaskStatus
  statusUpdatedAt: string
}

export interface WorkflowNodeLatestTaskOutput {
  nodeId: string
  task: Task
}

export interface WorkflowNodeTaskCount {
  nodeId: string
  count: number
}

export interface WorkflowNodeTaskRuntimeLink {
  accountId: string
  inputDigest?: string
  nodeId: string
  taskId: string
  workflowId: string
  workflowRunId: string
  workflowVersion: number
}

export interface ListWorkflowNodeTaskLinksInput {
  cursor?: string
  limit: number
  nodeId: string
  workflowId: string
}

export interface WorkflowNodeTaskHistoryRow {
  inputDigest?: string
  link: WorkflowNodeTaskLink
  task: Task
}

export interface ListWorkflowNodeTaskLinksResult {
  items: WorkflowNodeTaskHistoryRow[]
  nextCursor?: string
}

export interface WorkflowNodeTaskRepository {
  findTaskRuntimeLink(taskId: string): Promise<WorkflowNodeTaskRuntimeLink | undefined>
  recordReusedTask(link: WorkflowNodeTaskLink): Promise<boolean>
  linkNodeTask(link: WorkflowNodeTaskLink): Promise<void>
  listLatestNodeTasks(workflowId: string, tx?: import('../../../db/client').MinaDbTransaction): Promise<WorkflowNodeRuntimeRow[]>
  listLatestNodeTaskOutputs(workflowId: string): Promise<WorkflowNodeLatestTaskOutput[]>
  listNodeTaskCounts(workflowId: string): Promise<WorkflowNodeTaskCount[]>
  listNodeTaskLinks(input: ListWorkflowNodeTaskLinksInput): Promise<ListWorkflowNodeTaskLinksResult>
  listTaskRuntimeLinks(taskIds: readonly string[]): Promise<WorkflowNodeTaskRuntimeLink[]>
}
