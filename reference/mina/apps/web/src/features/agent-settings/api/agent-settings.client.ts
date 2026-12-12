import {
  ChainCatalogResponseSchema,
  type ChainCatalogResponse,
  type ChainKey,
} from '@mina/contracts/modules/agent/chain'
import {
  AgentContextSettingsResponseSchema,
  type AgentContextSettingsResponse,
  type UpsertAgentContextSettingsRequest,
} from '@mina/contracts/modules/agent/context-settings'
import {
  GenerationProfileLayerResponseSchema,
  GenerationProfileResponseSchema,
  type GenerationProfileLayerResponse,
  type GenerationProfileQuery,
  type GenerationProfileResponse,
  type GenerationProfileScope,
  type UpsertGenerationProfileLayerRequest,
  type UpsertGenerationProfileRequest,
} from '@mina/contracts/modules/agent/generation-profile'
import type { ReplacePromptModulesRequest } from '@mina/contracts/modules/agent/prompt-module'
import {
  PromptPackageExportResponseSchema,
  PromptPackageListResponseSchema,
  PromptPackageModuleListResponseSchema,
  PromptPackagePreviewResponseSchema,
  PromptPackageResponseSchema,
  PromptPackageDeleteResponseSchema,
  type CreatePromptPackageRequest,
  type ImportPromptPackageRequest,
  type PromptPackageExportResponse,
  type PromptPackageListResponse,
  type PromptPackageModuleListResponse,
  type PromptPackagePreviewResponse,
  type PromptPackageResponse,
  type UpdatePromptPackageRequest,
} from '@mina/contracts/modules/agent/prompt-package'
import {
  DeleteStyleProfileResponseSchema,
  StyleProfileResponseSchema,
  type StyleProfileResponse,
  type UpsertStyleProfileRequest,
} from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const getAgentChains = async (): Promise<ChainCatalogResponse> => {
  const response = await apiClient.api.agent.chains.$get()
  return readJson(response, ChainCatalogResponseSchema)
}

export const getGenerationProfile = async (
  query: GenerationProfileQuery = {},
): Promise<GenerationProfileResponse> => {
  const response = await apiClient.api.agent['generation-profile'].$get({ query })
  return readJson(response, GenerationProfileResponseSchema)
}

export const putGenerationProfile = async (
  input: UpsertGenerationProfileRequest,
): Promise<GenerationProfileResponse> => {
  const response = await apiClient.api.agent['generation-profile'].$put({ json: input })
  return readJson(response, GenerationProfileResponseSchema)
}

export const getGenerationProfileLayer = async (
  scope: GenerationProfileScope,
): Promise<GenerationProfileLayerResponse> => {
  const response = await apiClient.api.agent['generation-profile'].layer.$get({
    query: { scopeId: scope.id, scopeType: scope.type },
  })
  return readJson(response, GenerationProfileLayerResponseSchema)
}

/**
 * Pins a just-created canvas's model choices. The canvas already exists, so
 * a failure does not fail the creation (a retry would make a duplicate): it
 * comes back for the caller to tell the person, who can set the choices
 * again in the canvas's generation settings. Until then the canvas follows
 * its project or account.
 */
export const saveNewCanvasGenerationChoice = async (
  workflowId: string,
  choice: Pick<UpsertGenerationProfileLayerRequest, 'imageDefaults' | 'videoDefaults' | 'realPersonMode'>,
): Promise<unknown> => {
  if (!choice.imageDefaults && !choice.videoDefaults && (choice.realPersonMode ?? null) === null) return undefined
  try {
    await putGenerationProfileLayer({ scope: { id: workflowId, type: 'workflow' }, ...choice })
    return undefined
  } catch (error) {
    return error
  }
}

export const putGenerationProfileLayer = async (
  input: UpsertGenerationProfileLayerRequest,
): Promise<GenerationProfileLayerResponse> => {
  const response = await apiClient.api.agent['generation-profile'].layer.$put({ json: input })
  return readJson(response, GenerationProfileLayerResponseSchema)
}

export const getAgentContextSettings = async (): Promise<AgentContextSettingsResponse> => {
  const response = await apiClient.api.agent['context-settings'].$get()
  return readJson(response, AgentContextSettingsResponseSchema)
}

export const putAgentContextSettings = async (
  input: UpsertAgentContextSettingsRequest,
): Promise<AgentContextSettingsResponse> => {
  const response = await apiClient.api.agent['context-settings'].$put({ json: input })
  return readJson(response, AgentContextSettingsResponseSchema)
}

export const getPromptPackages = async (): Promise<PromptPackageListResponse> => {
  const response = await apiClient.api.agent['prompt-packages'].$get()
  return readJson(response, PromptPackageListResponseSchema)
}

export const createPromptPackage = async (
  input: CreatePromptPackageRequest,
): Promise<PromptPackageResponse> => {
  const response = await apiClient.api.agent['prompt-packages'].$post({ json: input })
  return readJson(response, PromptPackageResponseSchema)
}

export const updatePromptPackage = async (
  packageId: string,
  input: UpdatePromptPackageRequest,
): Promise<PromptPackageResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].$patch({
    json: input,
    param: { packageId },
  })
  return readJson(response, PromptPackageResponseSchema)
}

export const deletePromptPackage = async (packageId: string): Promise<void> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].$delete({
    param: { packageId },
  })
  await readJson(response, PromptPackageDeleteResponseSchema)
}

export const deactivatePromptPackage = async (packageId: string): Promise<void> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].deactivate.$post({ param: { packageId } })
  await readJson(response, PromptPackageDeleteResponseSchema)
}

export const activatePromptPackage = async (packageId: string): Promise<PromptPackageResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].activate.$post({
    param: { packageId },
  })
  return readJson(response, PromptPackageResponseSchema)
}

export const exportPromptPackage = async (packageId: string): Promise<PromptPackageExportResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].export.$get({
    param: { packageId },
  })
  return readJson(response, PromptPackageExportResponseSchema)
}

export const importPromptPackage = async (
  input: ImportPromptPackageRequest,
): Promise<PromptPackageResponse> => {
  const response = await apiClient.api.agent['prompt-packages'].import.$post({ json: input })
  return readJson(response, PromptPackageResponseSchema)
}

export const getPromptPackageModules = async (
  packageId: string,
  chainKey: ChainKey,
): Promise<PromptPackageModuleListResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].chains[':chainKey']['prompt-modules'].$get({
    param: { chainKey, packageId },
  })
  return readJson(response, PromptPackageModuleListResponseSchema)
}

export const replacePromptPackageModules = async (
  packageId: string,
  chainKey: ChainKey,
  input: ReplacePromptModulesRequest,
): Promise<PromptPackageModuleListResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].chains[':chainKey']['prompt-modules'].$put({
    json: input,
    param: { chainKey, packageId },
  })
  return readJson(response, PromptPackageModuleListResponseSchema)
}

export const getPromptPackagePreview = async (
  packageId: string,
  chainKey: ChainKey,
): Promise<PromptPackagePreviewResponse> => {
  const response = await apiClient.api.agent['prompt-packages'][':packageId'].chains[':chainKey']['prompt-preview'].$get({
    param: { chainKey, packageId },
  })
  return readJson(response, PromptPackagePreviewResponseSchema)
}

const styleScopeQuery = (scope: AssetScope) => ({ scopeId: scope.id, scopeType: scope.type })

export const getStyleProfile = async (scope: AssetScope): Promise<StyleProfileResponse> => {
  const response = await apiClient.api.agent['style-profile'].$get({ query: styleScopeQuery(scope) })
  return readJson(response, StyleProfileResponseSchema)
}

export const putStyleProfile = async (
  scope: AssetScope,
  input: UpsertStyleProfileRequest,
): Promise<StyleProfileResponse> => {
  const response = await apiClient.api.agent['style-profile'].$put({
    json: input,
    query: styleScopeQuery(scope),
  })
  return readJson(response, StyleProfileResponseSchema)
}

export const deleteStyleProfile = async (scope: AssetScope): Promise<void> => {
  const response = await apiClient.api.agent['style-profile'].$delete({ query: styleScopeQuery(scope) })
  await readJson(response, DeleteStyleProfileResponseSchema)
}
