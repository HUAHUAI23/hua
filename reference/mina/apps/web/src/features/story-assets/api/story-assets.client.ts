import { z } from 'zod'
import {
  DeleteStoryAssetResponseSchema,
  MergeStoryAssetsResponseSchema,
  MoveWorkflowStoryAssetsResponseSchema,
  StoryAssetListResponseSchema,
  StoryAssetImageCandidatesResponseSchema,
  StoryAssetResponseSchema,
  type AssetScope,
  type BindStoryAssetImageRequest,
  type BindStoryAssetVoiceRequest,
  type CreateStoryAssetRequest,
  type CreateStoryAssetVariantRequest,
  type MoveWorkflowStoryAssetsResponse,
  type MergeStoryAssetsResponse,
  type StoryAssetImageCandidate,
  type StoryAssetProductionRecipe,
  type StoryAssetListResponse,
  type StoryAssetResponse,
  type UpdateStoryAssetImageRequest,
  type UpdateStoryAssetRequest,
  type UpdateStoryAssetVariantRequest,
} from '@mina/contracts/modules/story-assets'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

/** Recipes belong to a state; omit `variantId` only for the asset seed. */
export const updateStoryAssetProductionRecipe = async (
  assetId: string,
  recipe: StoryAssetProductionRecipe,
  variantId?: string,
  renderKey?: string,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id']['production-recipe'].$patch({
    json: { recipe, ...(variantId ? { variantId } : {}), ...(renderKey ? { renderKey } : {}) },
    param: { id: assetId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const getStoryAsset = async (id: string) => {
  const response = await apiClient.api['story-assets'][':id'].$get({ param: { id } })
  return (await readJson(response, StoryAssetResponseSchema)).item
}

export const listStoryAssets = async (scope: AssetScope, coversOnly = false): Promise<StoryAssetListResponse> => {
  const query = coversOnly ? { images: 'covers' as const } : {}
  const response = scope.type === 'project'
    ? await apiClient.api.projects[':projectId']['story-assets'].$get({
        param: { projectId: scope.id }, query,
      })
    : await apiClient.api.workflows[':workflowId']['story-assets'].$get({
        param: { workflowId: scope.id }, query,
      })
  return readJson(response, StoryAssetListResponseSchema)
}

export const createStoryAsset = async (
  scope: AssetScope,
  input: CreateStoryAssetRequest,
): Promise<StoryAssetResponse> => {
  const response = scope.type === 'project'
    ? await apiClient.api.projects[':projectId']['story-assets'].$post({
        json: input,
        param: { projectId: scope.id },
      })
    : await apiClient.api.workflows[':workflowId']['story-assets'].$post({
        json: input,
        param: { workflowId: scope.id },
      })
  return readJson(response, StoryAssetResponseSchema)
}

export const moveWorkflowStoryAssetsToProject = async (
  workflowId: string,
  projectId: string,
): Promise<MoveWorkflowStoryAssetsResponse> => {
  const response = await apiClient.api.workflows[':workflowId']['story-assets']['move-to-project'].$post({
    json: { projectId },
    param: { workflowId },
  })
  return readJson(response, MoveWorkflowStoryAssetsResponseSchema)
}

export const updateStoryAsset = async (
  assetId: string,
  input: UpdateStoryAssetRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id'].$patch({
    json: input,
    param: { id: assetId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const deleteStoryAsset = async (assetId: string): Promise<void> => {
  const response = await apiClient.api['story-assets'][':id'].$delete({ param: { id: assetId } })
  await readJson(response, DeleteStoryAssetResponseSchema)
}

export const mergeStoryAssets = async (
  targetAssetId: string,
  sourceAssetId: string,
): Promise<MergeStoryAssetsResponse> => {
  const response = await apiClient.api['story-assets'][':id'].merge.$post({
    json: { sourceAssetId },
    param: { id: targetAssetId },
  })
  return readJson(response, MergeStoryAssetsResponseSchema)
}

export const bindStoryAssetImage = async (
  assetId: string,
  input: BindStoryAssetImageRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id'].images.$post({
    json: input,
    param: { id: assetId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

/** Rendered images that wait because the person's own image was kept. */
export const getStoryAssetCandidates = async (assetId: string): Promise<StoryAssetImageCandidate[]> =>
  (await readJson(await apiClient.api['story-assets'][':id'].candidates.$get({ param: { id: assetId } }), StoryAssetImageCandidatesResponseSchema)).items

export const dismissStoryAssetCandidate = async (assetId: string, candidateId: string) => {
  const response = await apiClient.api['story-assets'][':id'].candidates[':candidateId'].dismiss.$post({ param: { id: assetId, candidateId } })
  return readJson(response, z.object({ accepted: z.literal(true) }))
}

export const retryStoryAssetSync = async (assetId: string, candidateId: string) => {
  const response = await apiClient.api['story-assets'][':id'].candidates[':candidateId'].retry.$post({ param: { id: assetId, candidateId } })
  return readJson(response, z.object({ accepted: z.literal(true) }))
}

/** Takes a waiting image as its state's main image. */
export const adoptStoryAssetCandidate = async (assetId: string, candidateId: string): Promise<StoryAssetResponse> =>
  readJson(await apiClient.api['story-assets'][':id'].candidates[':candidateId'].adopt.$post({ param: { id: assetId, candidateId } }), StoryAssetResponseSchema)

export const createStoryAssetVariant = async (
  assetId: string,
  input: CreateStoryAssetVariantRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id'].variants.$post({
    json: input,
    param: { id: assetId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const updateStoryAssetVariant = async (
  variantId: string,
  input: UpdateStoryAssetVariantRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-asset-variants'][':id'].$patch({
    json: input,
    param: { id: variantId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const deleteStoryAssetVariant = async (variantId: string): Promise<void> => {
  const response = await apiClient.api['story-asset-variants'][':id'].$delete({
    param: { id: variantId },
  })
  await readJson(response, DeleteStoryAssetResponseSchema)
}

export const updateStoryAssetImage = async (
  assetId: string,
  imageId: string,
  input: UpdateStoryAssetImageRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id'].images[':imageId'].$patch({
    json: input,
    param: { id: assetId, imageId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const deleteStoryAssetImage = async (
  assetId: string,
  imageId: string,
): Promise<void> => {
  const response = await apiClient.api['story-assets'][':id'].images[':imageId'].$delete({
    param: { id: assetId, imageId },
  })
  await readJson(response, DeleteStoryAssetResponseSchema)
}

export const bindStoryAssetVoice = async (
  assetId: string,
  input: BindStoryAssetVoiceRequest,
): Promise<StoryAssetResponse> => {
  const response = await apiClient.api['story-assets'][':id'].voices.$post({
    json: input,
    param: { id: assetId },
  })
  return readJson(response, StoryAssetResponseSchema)
}

export const deleteStoryAssetVoice = async (
  assetId: string,
  voiceId: string,
): Promise<void> => {
  const response = await apiClient.api['story-assets'][':id'].voices[':voiceId'].$delete({
    param: { id: assetId, voiceId },
  })
  await readJson(response, DeleteStoryAssetResponseSchema)
}
