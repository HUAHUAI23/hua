import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { StorageMutationResult, StorageObjectListQuery } from '@mina/contracts/modules/storage'

import {
  deleteStorageObjects,
  emptyStorageTrash,
  expireStorageObjects,
  getStorageObjectUsage,
  getStorageUsage,
  listStorageObjects,
  restoreStorageObjects,
} from '../api/storage.client'
import { storageKeys } from '../api/storage-keys'

export const useStorageUsage = () =>
  useQuery({ queryFn: getStorageUsage, queryKey: storageKeys.usage() })

export const useStorageObjects = (query: Partial<StorageObjectListQuery>) =>
  useQuery({
    placeholderData: (previous) => previous,
    queryFn: () => listStorageObjects(query),
    queryKey: storageKeys.objects(query),
  })

export const useStorageObjectUsage = (mediaObjectId: string | undefined) =>
  useQuery({
    enabled: Boolean(mediaObjectId),
    queryFn: () => getStorageObjectUsage(mediaObjectId as string),
    queryKey: storageKeys.objectUsage(mediaObjectId ?? ''),
  })

/**
 * Every storage mutation changes both the totals and whichever list the screen
 * is on, so they all invalidate the same root rather than trying to patch a
 * page whose filters the caller does not know.
 */
const useStorageMutation = <TInput>(run: (input: TInput) => Promise<StorageMutationResult>) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: storageKeys.all })
    },
  })
}

export const useDeleteStorageObjects = () => useStorageMutation(deleteStorageObjects)
export const useRestoreStorageObjects = () => useStorageMutation(restoreStorageObjects)
export const useExpireStorageObjects = () => useStorageMutation(expireStorageObjects)
export const useEmptyStorageTrash = () => useStorageMutation<void>(() => emptyStorageTrash())
