import type {
  StorageMutationResult,
  StorageObjectListQuery,
  StorageObjectListResponse,
  StorageObjectUsage,
  StorageUsage,
} from '@mina/contracts/modules/storage'
import {
  StorageMutationResponseSchema,
  StorageObjectListResponseSchema,
  StorageObjectUsageResponseSchema,
  StorageUsageResponseSchema,
} from '@mina/contracts/modules/storage'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const storage = apiClient.api.account.storage

export const getStorageUsage = async (): Promise<StorageUsage> =>
  (await readJson(await storage.$get(), StorageUsageResponseSchema)).item

export const listStorageObjects = async (
  query: Partial<StorageObjectListQuery>,
): Promise<StorageObjectListResponse> =>
  readJson(
    await storage.objects.$get({ query: query as StorageObjectListQuery }),
    StorageObjectListResponseSchema,
  )

export const getStorageObjectUsage = async (mediaObjectId: string): Promise<StorageObjectUsage> =>
  (await readJson(
    await storage.objects[':mediaObjectId'].usage.$get({ param: { mediaObjectId } }),
    StorageObjectUsageResponseSchema,
  )).item

export const deleteStorageObjects = async (ids: string[]): Promise<StorageMutationResult> =>
  (await readJson(await storage.objects.delete.$post({ json: { ids } }), StorageMutationResponseSchema)).item

export const restoreStorageObjects = async (ids: string[]): Promise<StorageMutationResult> =>
  (await readJson(await storage.objects.restore.$post({ json: { ids } }), StorageMutationResponseSchema)).item

export const expireStorageObjects = async (ids: string[]): Promise<StorageMutationResult> =>
  (await readJson(await storage.objects.expire.$post({ json: { ids } }), StorageMutationResponseSchema)).item

export const emptyStorageTrash = async (): Promise<StorageMutationResult> =>
  (await readJson(await storage.trash.empty.$post(), StorageMutationResponseSchema)).item
