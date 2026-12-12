import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AdminStorageObjectListQuery,
  AdminStorageObjectListResponse,
  AdminUserStorageOverview,
  UpdateAdminUserStorageQuotaInput,
} from '@mina/contracts/modules/admin'

import type {
  StartStorageCleanupInput,
  StorageCleanupRunListQuery,
  StorageOrphanScanInput,
  UpdateStorageRetentionPolicyInput,
  UpdateRuntimeRetentionPolicyInput,
} from '@mina/contracts/modules/storage'

import {
  actOnAdminUserStorageObjects,
  getAdminUserStorageOverview,
  getStorageCleanupPreview,
  getStorageRetentionPolicy,
  listAdminUserStorageObjects,
  listStorageCleanupRuns,
  scanAdminUserStorageOrphans,
  startStorageCleanup,
  updateAdminUserStorageQuota,
  updateStorageRetentionPolicy,
  getRuntimeRetention, updateRuntimeRetention, previewRuntimeRetention, listRuntimeRetentionRuns,
} from '../api/admin.client'
import { adminKeys } from '../api/admin-keys'
import { storageKeys } from '../../storage/api/storage-keys'

const runtimeRetentionKey = [...adminKeys.storage(), 'runtime-retention'] as const
export const useRuntimeRetention = () => useQuery({ queryKey: runtimeRetentionKey, queryFn: getRuntimeRetention })
export const useRuntimeRetentionPreview = () => useQuery({ queryKey: [...runtimeRetentionKey, 'preview'], queryFn: previewRuntimeRetention })
export const useRuntimeRetentionRuns = () => useQuery({ queryKey: [...runtimeRetentionKey, 'runs'], queryFn: listRuntimeRetentionRuns })
export const useRuntimeRetentionMutation = () => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateRuntimeRetentionPolicyInput) => updateRuntimeRetention(input),
    onSuccess: async (view) => {
      client.setQueryData(runtimeRetentionKey, view)
      await client.invalidateQueries({ queryKey: runtimeRetentionKey })
    },
  })
}

export const useAdminUserStorageOverview = (userId: string | undefined) =>
  useQuery<AdminUserStorageOverview, Error>({
    enabled: Boolean(userId),
    queryFn: () => getAdminUserStorageOverview(userId ?? ''),
    queryKey: adminKeys.storageOverview(userId ?? ''),
  })

export const useAdminUserStorageObjects = (
  userId: string | undefined,
  query: AdminStorageObjectListQuery,
) =>
  useQuery<AdminStorageObjectListResponse, Error>({
    enabled: Boolean(userId),
    // The grid stays populated while the next page or a changed filter loads,
    // so paging a large library never flashes back to a skeleton.
    placeholderData: (previous) => previous,
    queryFn: () => listAdminUserStorageObjects(userId ?? '', query),
    queryKey: adminKeys.storageObjects(userId ?? '', query),
  })

/**
 * A quota change moves the number the sidebar meter and the upload guard both
 * read, so it invalidates the account's storage views as well as the admin
 * user list the balance and quota are summarized in.
 */
export const useAdminUserStorageQuotaMutation = (userId: string | undefined) => {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: UpdateAdminUserStorageQuotaInput) =>
      updateAdminUserStorageQuota(userId ?? '', input),
    onSuccess: async (overview) => {
      queryClient.setQueryData(adminKeys.storageOverview(userId ?? ''), overview)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.storage() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.users() }),
        queryClient.invalidateQueries({ queryKey: storageKeys.all }),
      ])
    },
  })
}

export const useStorageRetentionPolicy = () =>
  useQuery({ queryFn: getStorageRetentionPolicy, queryKey: adminKeys.storagePolicy() })

export const useStorageRetentionPolicyMutation = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateStorageRetentionPolicyInput) => updateStorageRetentionPolicy(input),
    onSuccess: async (view) => {
      queryClient.setQueryData(adminKeys.storagePolicy(), view)
      // The grace period is shown on the owner's own storage screen too, and the
      // preview is computed from the retention that just changed.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.storage() }),
        queryClient.invalidateQueries({ queryKey: storageKeys.all }),
      ])
    },
  })
}

export const useStorageCleanupPreview = (userId?: string) =>
  useQuery({
    queryFn: () => getStorageCleanupPreview(userId),
    queryKey: adminKeys.storageCleanupPreview(userId),
  })

export const useStorageCleanupRuns = (query: StorageCleanupRunListQuery) =>
  useQuery({
    placeholderData: (previous) => previous,
    queryFn: () => listStorageCleanupRuns(query),
    queryKey: adminKeys.storageCleanupRuns(),
  })

/**
 * A cleanup deletes bytes for accounts other than the operator's own, so it
 * invalidates every storage view rather than the one on screen.
 */
export const useStorageCleanupMutation = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: StartStorageCleanupInput) => startStorageCleanup(input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.storage() }),
        queryClient.invalidateQueries({ queryKey: storageKeys.all }),
      ])
    },
  })
}

export const useAdminStorageObjectAction = (userId: string | undefined) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { action: 'delete' | 'expire' | 'restore'; ids: string[]; reason?: string }) =>
      actOnAdminUserStorageObjects(input.action, userId ?? '', {
        ids: input.ids,
        ...(input.reason ? { reason: input.reason } : {}),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.storage() }),
        queryClient.invalidateQueries({ queryKey: storageKeys.all }),
      ])
    },
  })
}

/**
 * The scan reads the bucket rather than the database, so it is a mutation even
 * when it deletes nothing: there is no cache to keep, and running it twice is
 * a deliberate act rather than a refetch.
 */
export const useAdminStorageOrphanScan = (userId: string | undefined) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: StorageOrphanScanInput) => scanAdminUserStorageOrphans(userId ?? '', input),
    onSuccess: async (result) => {
      if (result.deleted) {
        await queryClient.invalidateQueries({ queryKey: adminKeys.storage() })
      }
    },
  })
}
