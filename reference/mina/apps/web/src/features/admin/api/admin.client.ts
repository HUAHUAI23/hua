import type { CreateAdminUserInput } from '@mina/contracts/modules/admin'
import type {
  AdjustAdminUserCreditsInput,
  BlockAdminUserInput,
  UnblockAdminUserInput,
  AdminCreditAdjustmentResponse,
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskDetail,
  AdminTaskListQuery,
  AdminTaskListResponse,
  AdminStorageObjectListQuery,
  AdminStorageObjectListResponse,
  AdminUserBillingOverview,
  AdminUserDetail,
  AdminUserListQuery,
  AdminUserListResponse,
  AdminUserStorageOverview,
  AdminUserSummary,
  UpdateAdminUserRiskInput,
  UpdateAdminUserAiProcessInput,
  UpdateAdminUserRoleInput,
  UpdateAdminUserStatusInput,
  UpdateAdminUserStorageQuotaInput,
} from '@mina/contracts/modules/admin'
import {
  AdminCreditAdjustmentResponseSchema,
  AdminStorageObjectListResponseSchema,
  AdminTaskAggregateResponseSchema,
  AdminTaskDetailResponseSchema,
  AdminTaskListResponseSchema,
  AdminUserBillingOverviewResponseSchema,
  AdminUserDetailResponseSchema,
  AdminUserListResponseSchema,
  AdminUserResponseSchema,
  AdminUserStorageOverviewResponseSchema,
} from '@mina/contracts/modules/admin'
import type {
  BillingTransactionDetail,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
  BillingTrendRange,
  BillingTrendResponse,
} from '@mina/contracts/modules/billing'
import {
  BillingTransactionDetailResponseSchema,
  BillingTransactionListResponseSchema,
  BillingTrendResponseSchema,
} from '@mina/contracts/modules/billing'

import type {
  StartStorageCleanupInput,
  StorageCleanupPreview,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageCleanupRunListResponse,
  StorageMutationResult,
  StorageOrphanScanInput,
  StorageOrphanScanResult,
  StorageRetentionPolicyView,
  UpdateStorageRetentionPolicyInput,
  UpdateRuntimeRetentionPolicyInput,
} from '@mina/contracts/modules/storage'
import {
  StorageCleanupPreviewResponseSchema,
  StorageCleanupRunListResponseSchema,
  StorageCleanupRunResponseSchema,
  StorageMutationResponseSchema,
  StorageOrphanScanResponseSchema,
  StorageRetentionPolicyResponseSchema,
  RuntimeRetentionResponseSchema,
  RuntimeRetentionPreviewResponseSchema,
  RuntimeRetentionRunsResponseSchema,
} from '@mina/contracts/modules/storage'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listAdminUsers = async (query: AdminUserListQuery): Promise<AdminUserListResponse> => {
  const response = await apiClient.api.admin.users.$get({ query })
  return readJson(response, AdminUserListResponseSchema)
}

export const getAdminUserDetail = async (userId: string): Promise<AdminUserDetail> => {
  const response = await apiClient.api.admin.users[':userId'].$get({ param: { userId } })
  return (await readJson(response, AdminUserDetailResponseSchema)).item
}

export const updateAdminUserStatus = async (
  userId: string,
  input: UpdateAdminUserStatusInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId'].status.$patch({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const updateAdminUserRisk = async (
  userId: string,
  input: UpdateAdminUserRiskInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId'].risk.$patch({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const updateAdminUserRole = async (
  userId: string,
  input: UpdateAdminUserRoleInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId'].role.$patch({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const updateAdminUserAiProcess = async (
  userId: string,
  input: UpdateAdminUserAiProcessInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId']['ai-process'].$patch({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const blockAdminUser = async (
  userId: string,
  input: BlockAdminUserInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId'].block.$post({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const unblockAdminUser = async (
  userId: string,
  input: UnblockAdminUserInput,
): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users[':userId'].block.$delete({ json: input, param: { userId } })
  return (await readJson(response, AdminUserResponseSchema)).item
}

export const adjustAdminUserCredits = async (
  userId: string,
  input: AdjustAdminUserCreditsInput,
): Promise<AdminCreditAdjustmentResponse> => {
  const response = await apiClient.api.admin.users[':userId'].credits.$post({ json: input, param: { userId } })
  return readJson(response, AdminCreditAdjustmentResponseSchema)
}

export const getAdminUserBillingOverview = async (userId: string): Promise<AdminUserBillingOverview> => {
  const response = await apiClient.api.admin.users[':userId'].billing.overview.$get({ param: { userId } })
  return (await readJson(response, AdminUserBillingOverviewResponseSchema)).item
}

export const getAdminUserBillingTrend = async (
  userId: string,
  range: BillingTrendRange,
): Promise<BillingTrendResponse> => {
  const response = await apiClient.api.admin.users[':userId'].billing.trend.$get({
    param: { userId },
    query: { range },
  })
  return readJson(response, BillingTrendResponseSchema)
}

export const listAdminUserBillingTransactions = async (
  userId: string,
  query: BillingTransactionsQuery,
): Promise<BillingTransactionListResponse> => {
  const response = await apiClient.api.admin.users[':userId'].billing.transactions.$get({
    param: { userId },
    query,
  })
  return readJson(response, BillingTransactionListResponseSchema)
}

export const getAdminUserBillingTransactionDetail = async (
  userId: string,
  transactionId: string,
): Promise<BillingTransactionDetail> => {
  const response = await apiClient.api.admin.users[':userId'].billing.transactions[':transactionId'].$get({
    param: { transactionId, userId },
  })
  return (await readJson(response, BillingTransactionDetailResponseSchema)).item
}

export const listAdminTasks = async (query: AdminTaskListQuery): Promise<AdminTaskListResponse> => {
  const response = await apiClient.api.admin.tasks.$get({ query })
  return readJson(response, AdminTaskListResponseSchema)
}

export const aggregateAdminTasks = async (query: AdminTaskAggregateQuery): Promise<AdminTaskAggregate> => {
  const response = await apiClient.api.admin.tasks.aggregate.$get({ query })
  return (await readJson(response, AdminTaskAggregateResponseSchema)).item
}

export const getAdminTaskDetail = async (taskId: string): Promise<AdminTaskDetail> => {
  const response = await apiClient.api.admin.tasks[':taskId'].$get({ param: { taskId } })
  return (await readJson(response, AdminTaskDetailResponseSchema)).item
}

export const getAdminUserStorageOverview = async (userId: string): Promise<AdminUserStorageOverview> => {
  const response = await apiClient.api.admin.users[':userId'].storage.$get({ param: { userId } })
  return (await readJson(response, AdminUserStorageOverviewResponseSchema)).item
}

export const listAdminUserStorageObjects = async (
  userId: string,
  query: AdminStorageObjectListQuery,
): Promise<AdminStorageObjectListResponse> => {
  const response = await apiClient.api.admin.users[':userId'].storage.objects.$get({
    param: { userId },
    query,
  })
  return readJson(response, AdminStorageObjectListResponseSchema)
}

export const updateAdminUserStorageQuota = async (
  userId: string,
  input: UpdateAdminUserStorageQuotaInput,
): Promise<AdminUserStorageOverview> => {
  const response = await apiClient.api.admin.users[':userId'].storage.quota.$patch({
    json: input,
    param: { userId },
  })
  return (await readJson(response, AdminUserStorageOverviewResponseSchema)).item
}

type AdminStorageObjectAction = 'delete' | 'expire' | 'restore'

export const actOnAdminUserStorageObjects = async (
  action: AdminStorageObjectAction,
  userId: string,
  input: { ids: string[]; reason?: string },
): Promise<StorageMutationResult> => {
  const objects = apiClient.api.admin.users[':userId'].storage.objects
  const endpoint = action === 'delete' ? objects.delete : action === 'expire' ? objects.expire : objects.restore
  const response = await endpoint.$post({ json: input, param: { userId } })
  return (await readJson(response, StorageMutationResponseSchema)).item
}

export const scanAdminUserStorageOrphans = async (
  userId: string,
  input: StorageOrphanScanInput,
): Promise<StorageOrphanScanResult> => {
  const response = await apiClient.api.admin.users[':userId'].storage.orphans.$post({
    json: input,
    param: { userId },
  })
  return (await readJson(response, StorageOrphanScanResponseSchema)).item
}

export const getStorageRetentionPolicy = async (): Promise<StorageRetentionPolicyView> => {
  const response = await apiClient.api.admin.storage.policy.$get()
  return (await readJson(response, StorageRetentionPolicyResponseSchema)).item
}

export const getRuntimeRetention = async () => (await readJson(
  await apiClient.api.admin.storage.runtime.policy.$get(), RuntimeRetentionResponseSchema,
)).item
export const updateRuntimeRetention = async (input: UpdateRuntimeRetentionPolicyInput) => (await readJson(
  await apiClient.api.admin.storage.runtime.policy.$put({ json: input }), RuntimeRetentionResponseSchema,
)).item
export const previewRuntimeRetention = async () => (await readJson(
  await apiClient.api.admin.storage.runtime.preview.$get(), RuntimeRetentionPreviewResponseSchema,
)).item
export const listRuntimeRetentionRuns = async () => readJson(
  await apiClient.api.admin.storage.runtime.runs.$get(), RuntimeRetentionRunsResponseSchema,
)

export const updateStorageRetentionPolicy = async (
  input: UpdateStorageRetentionPolicyInput,
): Promise<StorageRetentionPolicyView> => {
  const response = await apiClient.api.admin.storage.policy.$put({ json: input })
  return (await readJson(response, StorageRetentionPolicyResponseSchema)).item
}

export const getStorageCleanupPreview = async (userId?: string): Promise<StorageCleanupPreview> => {
  const response = await apiClient.api.admin.storage.cleanup.preview.$get({
    query: userId ? { userId } : {},
  })
  return (await readJson(response, StorageCleanupPreviewResponseSchema)).item
}

export const listStorageCleanupRuns = async (
  query: StorageCleanupRunListQuery,
): Promise<StorageCleanupRunListResponse> => {
  const response = await apiClient.api.admin.storage.cleanup.runs.$get({ query })
  return readJson(response, StorageCleanupRunListResponseSchema)
}

export const startStorageCleanup = async (input: StartStorageCleanupInput): Promise<StorageCleanupRun> => {
  const response = await apiClient.api.admin.storage.cleanup.runs.$post({ json: input })
  return (await readJson(response, StorageCleanupRunResponseSchema)).item
}

export const createAdminUser = async (input: CreateAdminUserInput): Promise<AdminUserSummary> => {
  const response = await apiClient.api.admin.users.$post({ json: input })
  return (await readJson(response, AdminUserResponseSchema)).item
}
