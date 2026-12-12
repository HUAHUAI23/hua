import { z } from 'zod'

import { AdminUserSummarySchema } from './admin-user.schemas'
import {
  StorageBreakdownSchema,
  StorageObjectListQuerySchema,
  StorageObjectListResponseSchema,
  StorageObjectSchema,
  StorageObjectSortSchema,
  StorageUsageSchema,
} from '../storage/storage.schemas'

/**
 * The administration console reads the same storage vocabulary the owner does.
 * These are names, not second definitions: one shape keeps the two screens from
 * disagreeing about what "used" or "trashed" means.
 */
export const AdminStorageBreakdownSchema = StorageBreakdownSchema
export const AdminStorageObjectSchema = StorageObjectSchema
export const AdminStorageObjectSortSchema = StorageObjectSortSchema
export const AdminStorageObjectListQuerySchema = StorageObjectListQuerySchema
export const AdminStorageObjectListResponseSchema = StorageObjectListResponseSchema

export const AdminUserStorageOverviewSchema = StorageUsageSchema.extend({
  accountId: z.string().min(1),
  /** What the account gets without its own ceiling (its tier's, or the platform's), for "reset to default". */
  defaultQuotaBytes: z.number().int().nonnegative(),
  /** Bytes held by soft-deleted objects, which no longer count against usage. */
  deletedBytes: z.number().int().nonnegative(),
  /** `account` when an administrator set an explicit ceiling on this account. */
  quotaSource: z.enum(['account', 'tier', 'platform']),
  user: AdminUserSummarySchema,
})

export const AdminUserStorageOverviewResponseSchema = z.object({
  item: AdminUserStorageOverviewSchema,
})

/**
 * `quotaBytes: null` clears the override and puts the account back on the
 * platform default, which is a different state from setting the same number.
 */
export const UpdateAdminUserStorageQuotaSchema = z.object({
  quotaBytes: z.number().int().nonnegative().max(1_000_000_000_000_000).nullable(),
  reason: z.string().trim().min(1).max(500).optional(),
})

/**
 * An administrator acting on someone else's files states why: the reason is
 * written to that account's own moderation history, not only to a log.
 */
export const AdminStorageObjectActionSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  reason: z.string().trim().min(1).max(500).optional(),
})

export type AdminStorageBreakdown = z.infer<typeof AdminStorageBreakdownSchema>
export type AdminStorageObject = z.infer<typeof AdminStorageObjectSchema>
export type AdminStorageObjectAction = z.infer<typeof AdminStorageObjectActionSchema>
export type AdminStorageObjectListQuery = z.infer<typeof AdminStorageObjectListQuerySchema>
export type AdminStorageObjectListResponse = z.infer<typeof AdminStorageObjectListResponseSchema>
export type AdminStorageObjectSort = z.infer<typeof AdminStorageObjectSortSchema>
export type AdminUserStorageOverview = z.infer<typeof AdminUserStorageOverviewSchema>
export type AdminUserStorageOverviewResponse = z.infer<typeof AdminUserStorageOverviewResponseSchema>
export type UpdateAdminUserStorageQuotaInput = z.infer<typeof UpdateAdminUserStorageQuotaSchema>
