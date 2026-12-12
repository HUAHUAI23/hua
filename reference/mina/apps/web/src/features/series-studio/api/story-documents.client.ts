import {
  ApplyStoryDocumentProposalResponseSchema,
  StoryDocumentDiffResponseSchema,
  StoryDocumentHistoryResponseSchema,
  StoryDocumentListResponseSchema,
  StoryDocumentProposalResponseSchema,
  StoryDocumentResponseSchema,
  StoryDocumentRevisionListResponseSchema,
  StoryDocumentVersionResponseSchema,
  type ApplyStoryDocumentProposalResponse,
  type CreateStoryDocumentInput,
  type SaveStoryDocumentInput,
  type StoryDocumentDiff,
  type StoryDocumentHistoryResponse,
  type StoryDocumentListResponse,
  type StoryDocumentProposal,
  type StoryDocumentProposalDecision,
  type StoryDocumentResponse,
  type StoryDocumentRevisionListResponse,
  type StoryDocumentType,
  type StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listStoryDocuments = async (
  scope: AssetScope,
  query: { docType?: StoryDocumentType; episodeId?: string } = {},
  signal?: AbortSignal,
): Promise<StoryDocumentListResponse> => {
  const response = await apiClient.api['story-documents'].$get({
    query: {
      scopeId: scope.id,
      scopeType: scope.type,
      ...(query.docType ? { docType: query.docType } : {}),
      ...(query.episodeId ? { episodeId: query.episodeId } : {}),
    },
  }, signal ? { init: { signal } } : undefined)
  return readJson(response, StoryDocumentListResponseSchema)
}

export const saveStoryDocument = async (
  documentId: string,
  input: SaveStoryDocumentInput,
): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api['story-documents'][':id'].$put({
    json: input,
    param: { id: documentId },
  })
  return readJson(response, StoryDocumentResponseSchema)
}

export const getStoryDocument = async (documentId: string, signal?: AbortSignal): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api['story-documents'][':id'].$get({ param: { id: documentId } }, signal ? { init: { signal } } : undefined)
  return readJson(response, StoryDocumentResponseSchema)
}

export const finalizeStoryDocument = async (documentId: string): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api['story-documents'][':id'].finalize.$post({
    param: { id: documentId },
  })
  return readJson(response, StoryDocumentResponseSchema)
}

export const createStoryDocument = async (
  input: CreateStoryDocumentInput,
): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api['story-documents'].$post({ json: input })
  return readJson(response, StoryDocumentResponseSchema)
}

export const listStoryDocumentRevisions = async (
  documentId: string,
  query: { cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<StoryDocumentRevisionListResponse> => {
  const response = await apiClient.api['story-documents'][':id'].revisions.$get({
    param: { id: documentId },
    query: {
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 20,
    },
  }, signal ? { init: { signal } } : undefined)
  return readJson(response, StoryDocumentRevisionListResponseSchema)
}

export const listStoryDocumentHistory = async (
  documentId: string,
  query: { cursor?: string; limit?: number } = {},
): Promise<StoryDocumentHistoryResponse> => {
  const response = await apiClient.api['story-documents'][':id'].history.$get({
    param: { id: documentId },
    query: { ...(query.cursor ? { cursor: query.cursor } : {}), limit: query.limit ?? 30 },
  })
  return readJson(response, StoryDocumentHistoryResponseSchema)
}

export const getStoryDocumentVersion = async (
  documentId: string,
  version: number,
): Promise<StoryDocumentVersion> => {
  const response = await apiClient.api['story-documents'][':id'].versions[':version'].$get({
    param: { id: documentId, version: String(version) },
  })
  return (await readJson(response, StoryDocumentVersionResponseSchema)).item
}

export const getStoryDocumentDiff = async (
  documentId: string,
  fromVersion: number,
  toVersion: number,
): Promise<StoryDocumentDiff> => {
  const response = await apiClient.api['story-documents'][':id'].diff.$get({
    param: { id: documentId },
    query: { fromVersion, toVersion },
  })
  return (await readJson(response, StoryDocumentDiffResponseSchema)).item
}

export const restoreStoryDocument = async (
  documentId: string,
  sourceVersion: number,
  expectedCurrentVersion: number,
): Promise<StoryDocumentResponse> => {
  const response = await apiClient.api['story-documents'][':id'].restore.$post({
    json: { expectedCurrentVersion, sourceVersion },
    param: { id: documentId },
  })
  return readJson(response, StoryDocumentResponseSchema)
}

export const getStoryDocumentProposal = async (
  documentId: string,
  proposalId: string,
): Promise<StoryDocumentProposal> => {
  const response = await apiClient.api['story-documents'][':id'].proposals[':proposalId'].$get({
    param: { id: documentId, proposalId },
  })
  return (await readJson(response, StoryDocumentProposalResponseSchema)).item
}

export const decideStoryDocumentProposal = async (
  documentId: string,
  proposalId: string,
  decisions: Record<string, StoryDocumentProposalDecision>,
): Promise<StoryDocumentProposal> => {
  const response = await apiClient.api['story-documents'][':id'].proposals[':proposalId'].decisions.$patch({
    json: { decisions },
    param: { id: documentId, proposalId },
  })
  return (await readJson(response, StoryDocumentProposalResponseSchema)).item
}

export const applyStoryDocumentProposal = async (
  documentId: string,
  proposalId: string,
  input: { expectedCurrentVersion: number; resolvedContent?: string },
): Promise<ApplyStoryDocumentProposalResponse> => {
  const response = await apiClient.api['story-documents'][':id'].proposals[':proposalId'].apply.$post({
    json: input,
    param: { id: documentId, proposalId },
  })
  return readJson(response, ApplyStoryDocumentProposalResponseSchema)
}

export const rejectStoryDocumentProposal = async (
  documentId: string,
  proposalId: string,
): Promise<StoryDocumentProposal> => {
  const response = await apiClient.api['story-documents'][':id'].proposals[':proposalId'].reject.$post({
    json: { expectedStatus: 'pending' },
    param: { id: documentId, proposalId },
  })
  return (await readJson(response, StoryDocumentProposalResponseSchema)).item
}
