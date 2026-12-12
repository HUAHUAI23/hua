import {
  TaskCostEstimateResponseSchema,
  type EstimateTaskCostInput,
  type TaskCostEstimateResponse,
} from '@mina/contracts/modules/tasks'

import { apiClient } from '../../../../lib/api-client'
import { readJson } from '../../../../lib/http'

export const estimateTaskCost = async (
  input: EstimateTaskCostInput,
): Promise<TaskCostEstimateResponse> => {
  const response = await apiClient.api.tasks.estimate.$post({ json: input })
  return readJson(response, TaskCostEstimateResponseSchema)
}
