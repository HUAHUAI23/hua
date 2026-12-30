import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { LocalizedErrorDetails } from '@mina/contracts/schemas/api-error'
import type { WorkflowRunMode, WorkflowRunStatus } from '@mina/contracts/modules/workflows'

export interface WorkflowExecutionConstraints {
  version: 1
  semanticHash: string
  /** Only unpinned last-frame reads from these nodes may resolve after admission. */
  deferredSources?: string[]
  nodes: Record<string, import('../../../lib/generation-authorization').GenerationAuthorization>
}

export interface WorkflowRunRecord {
  executionConstraints?: WorkflowExecutionConstraints
  accountId: string
  completedAt?: string
  createdAt: string
  error?: LocalizedErrorDetails
  id: string
  idempotencyKey?: string
  runMode: WorkflowRunMode
  scopeGroupNodeId?: string
  selectedNodeId: string
  startedAt?: string
  status: WorkflowRunStatus
  updatedAt: string
  workflowId: string
  workflowVersion: number
}

export interface ClaimedWorkflowRun extends WorkflowRunRecord {
  leaseToken: string
}

export interface WorkflowRunStateSummary {
  failed: number
  pending: number
  running: number
  skipped: number
  succeeded: number
  total: number
}

export interface WorkflowRunNodeExecutionItem {
  node: WorkflowCanvasNode
  state: {
    inputDigest?: string
    nodeId: string
    taskId?: string
  }
}

export interface WorkflowRunNodeDependency {
  dependsOnNodeId: string
  nodeId: string
  workflowRunId: string
}

export interface WorkflowRunSnapshot {
  dependencies: WorkflowRunNodeDependency[]
  edges: WorkflowCanvasEdge[]
  executableNodeIds: string[]
  nodes: WorkflowCanvasNode[]
  run: WorkflowRunRecord
}
