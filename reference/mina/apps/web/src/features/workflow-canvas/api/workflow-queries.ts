import type {
  CreateWorkflowRunInput,
  WorkflowNodeTaskHistoryQuery,
  WorkflowNodeTaskHistoryResponse,
  WorkflowMediaGalleryManifest,
  WorkflowMediaGalleryExportRequest,
  WorkflowResponse,
  WorkflowRunListQuery,
  WorkflowRunListResponse,
  WorkflowRunResponse,
} from '@mina/contracts/modules/workflows'
import type { TaskResponse } from '@mina/contracts/modules/tasks'
import { manualRun } from '../domain/manual-run'
import {
  WorkflowNodeTaskHistoryResponseSchema,
  WorkflowMediaGalleryManifestSchema,
  WorkflowResponseSchema,
  WorkflowRunListResponseSchema,
  WorkflowRunResponseSchema,
} from '@mina/contracts/modules/workflows'
import { TaskResponseSchema } from '@mina/contracts/modules/tasks'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const getWorkflow = async (workflowId: string): Promise<WorkflowResponse> => {
  const response = await apiClient.api.workflows[':id'].$get({ param: { id: workflowId } })
  return readJson(response, WorkflowResponseSchema)
}

export const listWorkflowRuns = async (
  workflowId: string,
  query: Partial<Pick<WorkflowRunListQuery, 'cursor' | 'limit'>> = {},
  signal?: AbortSignal,
): Promise<WorkflowRunListResponse> => {
  const response = await apiClient.api.workflows[':id'].runs.$get({
    param: { id: workflowId },
    query: {
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 50,
    },
  }, signal ? { init: { signal } } : undefined)
  return readJson(response, WorkflowRunListResponseSchema)
}

export const createWorkflowRun = async (
  workflowId: string,
  input: CreateWorkflowRunInput,
): Promise<WorkflowRunResponse> => {
  const response = await apiClient.api.workflows[':id'].runs.$post({
    json: input,
    param: { id: workflowId },
  })
  return readJson(response, WorkflowRunResponseSchema)
}

export const runCanvasNode = (workflowId: string, selectedNodeId: string) =>
  manualRun(workflowId, selectedNodeId, idempotencyKey => createWorkflowRun(workflowId, { selectedNodeId, idempotencyKey }))

export const getTask = async (taskId: string): Promise<TaskResponse> => {
  const response = await apiClient.api.tasks[':id'].$get({ param: { id: taskId } })
  return readJson(response, TaskResponseSchema)
}

export const listNodeTasks = async (
  workflowId: string,
  nodeId: string,
  query: Partial<WorkflowNodeTaskHistoryQuery> = {},
): Promise<WorkflowNodeTaskHistoryResponse> => {
  const response = await apiClient.api.workflows[':id'].nodes[':nodeId'].tasks.$get({
    param: { id: workflowId, nodeId },
    query: {
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 25,
    },
  })
  return readJson(response, WorkflowNodeTaskHistoryResponseSchema)
}

export const getWorkflowMediaGalleryManifest = async (
  workflowId: string,
  signal?: AbortSignal,
): Promise<WorkflowMediaGalleryManifest> => {
  const response = await apiClient.api.workflows[':id']['media-gallery'].manifest.$get(
    { param: { id: workflowId } },
    signal ? { init: { signal } } : undefined,
  )
  return readJson(response, WorkflowMediaGalleryManifestSchema)
}

export const exportWorkflowMediaGallery = async (
  workflowId: string,
  request: WorkflowMediaGalleryExportRequest,
): Promise<Response> => apiClient.api.workflows[':id']['media-gallery'].export.$post({
  param: { id: workflowId },
  json: request,
})
