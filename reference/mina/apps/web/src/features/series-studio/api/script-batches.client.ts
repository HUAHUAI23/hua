import {
  DeleteScriptBatchesResponseSchema,
  ScriptBatchListResponseSchema,
  ScriptBatchResponseSchema,
  type CreateScriptBatchRequest,
  type ScriptBatchListResponse,
  type ScriptBatchResponse,
} from '@mina/contracts/modules/series/script-batch'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listScriptBatches = async (projectId: string, signal?: AbortSignal): Promise<ScriptBatchListResponse> => {
  const response = await apiClient.api.projects[':projectId']['script-batches'].$get({
    param: { projectId },
  }, signal ? { init: { signal } } : undefined)
  return readJson(response, ScriptBatchListResponseSchema)
}

export const createScriptBatch = async (
  projectId: string,
  input: CreateScriptBatchRequest,
): Promise<ScriptBatchResponse> => {
  const response = await apiClient.api.projects[':projectId']['script-batches'].$post({
    json: input,
    param: { projectId },
  })
  return readJson(response, ScriptBatchResponseSchema)
}

export const clearScriptBatches = async (projectId: string): Promise<void> => {
  const response = await apiClient.api.projects[':projectId']['script-batches'].$delete({
    param: { projectId },
  })
  await readJson(response, DeleteScriptBatchesResponseSchema)
}
