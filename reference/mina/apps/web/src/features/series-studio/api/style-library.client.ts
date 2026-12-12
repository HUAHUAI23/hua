import {
  ApplyStyleLibraryRequestSchema,
  StyleLibraryListResponseSchema,
  StyleLibraryTagsResponseSchema,
  StyleLibraryResponseSchema,
  type ApplyStyleLibraryRequest,
} from '@mina/contracts/modules/style-library'
import { StyleProfileResponseSchema } from '@mina/contracts/modules/agent/style-profile'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listStyleLibrary = async (query: { q?: string; tag?: string } = {}) =>
  readJson(await apiClient.api['style-library'].$get({ query: { limit: 60, ...query } }), StyleLibraryListResponseSchema)

export const listStyleLibraryTags = async () =>
  readJson(await apiClient.api['style-library'].tags.$get({}), StyleLibraryTagsResponseSchema)

export const getStyleLibraryItem = async (templateId: string) =>
  readJson(await apiClient.api['style-library'][':templateId'].$get({ param: { templateId } }), StyleLibraryResponseSchema)

export const applyStyleLibrary = async (templateId: string, projectId: string, input: ApplyStyleLibraryRequest) =>
  readJson(await apiClient.api['style-library'][':templateId'].apply[':projectId'].$post({ param: { templateId, projectId }, json: ApplyStyleLibraryRequestSchema.parse(input) }), StyleProfileResponseSchema)
