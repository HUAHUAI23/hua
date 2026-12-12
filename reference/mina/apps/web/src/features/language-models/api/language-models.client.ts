import {
  DeleteLanguageModelResponseSchema,
  LanguageModelListResponseSchema,
  PlatformLanguageModelsResponseSchema,
  LanguageModelResponseSchema,
  type CreateLanguageModel,
  type UpdateLanguageModel,
  AccountLanguageModelsResponseSchema,
  type LanguageModelPreferencesQuery,
  type UpdateLanguageModelPreferences,
  MediaProbeResponseSchema,
  type MediaProbeRequest,
} from '@mina/contracts/modules/language-models'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const admin = apiClient.api.admin['language-models']

export const getModelPreferences = async (query: LanguageModelPreferencesQuery = {}) =>
  readJson(await apiClient.api['language-models'].preferences.$get({ query }), AccountLanguageModelsResponseSchema)
export const updateModelPreferences = async (json: UpdateLanguageModelPreferences) =>
  readJson(await apiClient.api['language-models'].preferences.$put({ json }), AccountLanguageModelsResponseSchema)

/** What the platform's AI lets a conversation or script switch to, with credit prices. */
export const getPlatformLanguageModels = async () => readJson(await apiClient.api['language-models'].platform.$get(), PlatformLanguageModelsResponseSchema)

/** The enabled models, as every model picker lists them. */
export const getLanguageModels = async () => readJson(await apiClient.api['language-models'].$get(), LanguageModelListResponseSchema)

export const getAdminLanguageModels = async () => readJson(await admin.$get(), LanguageModelListResponseSchema)
export const createLanguageModel = async (json: CreateLanguageModel) => (await readJson(await admin.$post({ json }), LanguageModelResponseSchema)).item
export const updateLanguageModel = async (modelId: string, json: UpdateLanguageModel) =>
  (await readJson(await admin[':modelId'].$put({ param: { modelId }, json }), LanguageModelResponseSchema)).item
export const deleteLanguageModel = async (modelId: string): Promise<void> => { await readJson(await admin[':modelId'].$delete({ param: { modelId } }), DeleteLanguageModelResponseSchema) }
export const reorderLanguageModels = async (ids: string[]) => readJson(await admin.order.$put({ json: { ids } }), LanguageModelListResponseSchema)

/** Sends a short known clip through a model's routes: whether it really reads video or transcribes audio. */
export const probeLanguageModel = async (json: MediaProbeRequest) => readJson(await apiClient.api['language-models'].probe.$post({ json }), MediaProbeResponseSchema)
