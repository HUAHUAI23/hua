import {
  DeleteStyleProfileResponseSchema,
  StyleProfileResponseSchema,
  type StyleProfileResponse,
  type UpsertStyleProfileRequest,
  type RestoreStyleProfileRequest,
} from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const queryFor = (scope: AssetScope) => ({ scopeId: scope.id, scopeType: scope.type })

export const getProjectStyleProfile = async (scope: AssetScope): Promise<StyleProfileResponse> => {
  const response = await apiClient.api.agent['style-profile'].$get({ query: queryFor(scope) })
  return readJson(response, StyleProfileResponseSchema)
}

export const updateProjectStyleProfile = async (
  scope: AssetScope,
  input: UpsertStyleProfileRequest,
): Promise<StyleProfileResponse> => {
  const response = await apiClient.api.agent['style-profile'].$put({
    json: input,
    query: queryFor(scope),
  })
  return readJson(response, StyleProfileResponseSchema)
}

export const deleteProjectStyleProfile = async (scope: AssetScope): Promise<void> => {
  const response = await apiClient.api.agent['style-profile'].$delete({ query: queryFor(scope) })
  await readJson(response, DeleteStyleProfileResponseSchema)
}

export const getStyleHistory = async (scope: AssetScope) => {
  const { StyleHistoryResponseSchema } = await import('@mina/contracts/modules/agent/style-profile')
  return readJson(await apiClient.api.agent['style-profile'].history.$get({ query: queryFor(scope) }), StyleHistoryResponseSchema)
}

export const restoreStyleProfile = async (scope: AssetScope, input: RestoreStyleProfileRequest): Promise<StyleProfileResponse> =>
  readJson(await apiClient.api.agent['style-profile'].restore.$post({ query: queryFor(scope), json: input }), StyleProfileResponseSchema)
