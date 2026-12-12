import type {
  PlatformPackKind,
  PlatformPackListResponse,
  PlatformPackStatus,
} from '@mina/contracts/modules/admin'
import {
  PlatformPackListResponseSchema,
  PlatformPackResponseSchema,
} from '@mina/contracts/modules/admin'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const adminPackKeys = {
  all: ['admin', 'packs'] as const,
}

export const listPlatformPacks = async (): Promise<PlatformPackListResponse> => {
  const response = await apiClient.api.admin.packs.$get()
  return readJson(response, PlatformPackListResponseSchema)
}

export const promotePlatformPack = async (
  kind: PlatformPackKind,
  sourcePackageId: string,
): Promise<PlatformPackStatus> => {
  const response = await apiClient.api.admin.packs[':kind'].promote.$post({
    json: { sourcePackageId },
    param: { kind },
  })
  return (await readJson(response, PlatformPackResponseSchema)).item
}

export const resetPlatformPack = async (kind: PlatformPackKind): Promise<PlatformPackStatus> => {
  const response = await apiClient.api.admin.packs[':kind'].reset.$post({ param: { kind } })
  return (await readJson(response, PlatformPackResponseSchema)).item
}
