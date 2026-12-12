import {
  DeleteEpisodeResponseSchema,
  EpisodeListResponseSchema,
  EpisodeResponseSchema,
  type CreateEpisodeRequest,
  type EpisodeListResponse,
  type EpisodeResponse,
  type EpisodeExportRequest,
  type UpdateEpisodeRequest,
} from '@mina/contracts/modules/series/episode'
import {
  EpisodeAssetListResponseSchema,
  EpisodeAssetMembershipResponseSchema,
  type EpisodeAssetListResponse,
  type EpisodeAssetUsage,
} from '@mina/contracts/modules/series/episode-asset'
import {
  CompilePreflightResponseSchema,
  type CompilePreflightRequest,
  type CompilePreflightResponse,
} from '@mina/contracts/modules/agent/compile-preflight'

import { apiClient } from '../../../lib/api-client'
import { readBlob, readJson } from '../../../lib/http'

export const listEpisodes = async (projectId: string, signal?: AbortSignal): Promise<EpisodeListResponse> => {
  const response = await apiClient.api.projects[':projectId'].episodes.$get({
    param: { projectId },
  }, signal ? { init: { signal } } : undefined)
  return readJson(response, EpisodeListResponseSchema)
}

export const getEpisode = async (episodeId: string, signal?: AbortSignal): Promise<EpisodeResponse> => {
  const response = await apiClient.api.episodes[':id'].$get({ param: { id: episodeId } }, signal ? { init: { signal } } : undefined)
  return readJson(response, EpisodeResponseSchema)
}

export const createEpisode = async (
  projectId: string,
  input: CreateEpisodeRequest,
): Promise<EpisodeResponse> => {
  const response = await apiClient.api.projects[':projectId'].episodes.$post({
    json: input,
    param: { projectId },
  })
  return readJson(response, EpisodeResponseSchema)
}

export const updateEpisode = async (
  episodeId: string,
  input: UpdateEpisodeRequest,
): Promise<EpisodeResponse> => {
  const response = await apiClient.api.episodes[':id'].$patch({
    json: input,
    param: { id: episodeId },
  })
  return readJson(response, EpisodeResponseSchema)
}

export const deleteEpisode = async (episodeId: string): Promise<void> => {
  const response = await apiClient.api.episodes[':id'].$delete({ param: { id: episodeId } })
  await readJson(response, DeleteEpisodeResponseSchema)
}

export const exportEpisodeMedia = async (
  episodeId: string,
  input: EpisodeExportRequest,
): Promise<Blob> => {
  const response = await apiClient.api.episodes[':id'].exports.$post({
    json: input,
    param: { id: episodeId },
  })
  return readBlob(response)
}

export const listEpisodeAssets = async (episodeId: string, signal?: AbortSignal): Promise<EpisodeAssetListResponse> => {
  const response = await apiClient.api.episodes[':id'].assets.$get({ param: { id: episodeId } }, signal ? { init: { signal } } : undefined)
  return readJson(response, EpisodeAssetListResponseSchema)
}

export const addEpisodeAsset = async (episodeId: string, assetId: string): Promise<void> => {
  const response = await apiClient.api.episodes[':id'].assets[':assetId'].$put({
    param: { assetId, id: episodeId },
  })
  await readJson(response, EpisodeAssetMembershipResponseSchema)
}

export const removeEpisodeAsset = async (episodeId: string, assetId: string): Promise<void> => {
  const response = await apiClient.api.episodes[':id'].assets[':assetId'].$delete({
    param: { assetId, id: episodeId },
  })
  await readJson(response, EpisodeAssetMembershipResponseSchema)
}

export const compilePreflight = async (
  input: CompilePreflightRequest,
): Promise<CompilePreflightResponse> => {
  const response = await apiClient.api.agent['compile-preflight'].$post({ json: input })
  return readJson(response, CompilePreflightResponseSchema)
}

export const setEpisodeAssetUsages = async (episodeId: string, assetId: string, usages: EpisodeAssetUsage[]): Promise<void> => {
  const response = await apiClient.api.episodes[':id'].assets[':assetId'].usages.$put({
    json: { usages }, param: { assetId, id: episodeId },
  })
  await readJson(response, EpisodeAssetMembershipResponseSchema)
}
