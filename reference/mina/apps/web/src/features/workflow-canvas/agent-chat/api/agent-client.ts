import {
  ChainCatalogResponseSchema,
  type ChainCatalogResponse,
} from '@mina/contracts/modules/agent/chain'
import {
  AgentPlanResponseSchema,
  type AgentPlanResponse,
} from '@mina/contracts/modules/agent/plan-graph'
import {
  PromptModuleListResponseSchema,
  type AppendPromptModuleSuggestionRequest,
  type PromptModuleListResponse,
} from '@mina/contracts/modules/agent/prompt-module'

import { apiClient } from '../../../../lib/api-client'
import { readJson } from '../../../../lib/http'

export const getAgentChainCatalog = async (): Promise<ChainCatalogResponse> => {
  const response = await apiClient.api.agent.chains.$get()
  return readJson(response, ChainCatalogResponseSchema)
}

export const getAgentPlan = async (planId: string): Promise<AgentPlanResponse> => {
  const response = await apiClient.api.agent.plans[':planId'].$get({ param: { planId } })
  return readJson(response, AgentPlanResponseSchema)
}

export const recompileAssetPlan = async (planId: string): Promise<AgentPlanResponse> => {
  const response = await apiClient.api.agent.plans[':planId']['recompile-assets'].$post({ param: { planId } })
  return readJson(response, AgentPlanResponseSchema)
}

export const appendPromptModuleSuggestion = async (
  input: AppendPromptModuleSuggestionRequest,
): Promise<PromptModuleListResponse> => {
  const response = await apiClient.api.agent['prompt-module-suggestions'].$post({ json: input })
  return readJson(response, PromptModuleListResponseSchema)
}
