import { z } from 'zod'
import { IsoDateTimeSchema } from '../tasks/task.schemas'

export const MEMBERSHIP_IMPORT_MAX_ROWS = 500
export const MEMBERSHIP_IMPORT_MAX_BYTES = 8 * 1024 * 1024
export const MEMBERSHIP_IMPORT_CHUNK_SIZE = 50
export const MEMBERSHIP_IMPORT_REQUIRED_HEADERS = ['网站用户注册手机号', '赠送的月数'] as const

export const MembershipImportRowSchema = z.object({
  rowNumber: z.number().int().min(2).max(1_048_576),
  phone: z.string().regex(/^\+861[3-9]\d{9}$/),
  months: z.number().int().min(1).max(120),
})
export const MembershipImportIssueSchema = z.enum(['invalid_phone', 'invalid_months', 'formula', 'duplicate', 'user_not_found', 'permanent_membership', 'account_unavailable'])
export const MembershipImportPreviewRowSchema = z.object({
  rowNumber: z.number().int().positive(),
  phone: z.string().max(256),
  months: z.number().int().nullable(),
  issue: MembershipImportIssueSchema.optional(),
  userDisplayName: z.string().optional(),
  currentTierName: z.string().nullable().optional(),
  currentExpiresAt: IsoDateTimeSchema.nullable().optional(),
  projectedExpiresAt: IsoDateTimeSchema.optional(),
})
export const MembershipImportPreviewSchema = z.object({
  worksheet: z.string(),
  worksheets: z.array(z.string()).max(128),
  tierId: z.string(),
  readyRows: z.number().int().nonnegative(),
  rows: z.array(MembershipImportPreviewRowSchema).max(MEMBERSHIP_IMPORT_MAX_ROWS),
})
export const MembershipImportUploadSchema = z.object({ tierId: z.string().min(1), worksheet: z.string().max(255).optional() })
export const MembershipImportWorkbookSchema = z.object({ worksheets: z.array(z.string()).min(1).max(128) })
export const MembershipImportExecuteSchema = z.object({
  idempotencyKey: z.string().uuid(),
  tierId: z.string().min(1),
  rows: z.array(MembershipImportRowSchema).min(1).max(MEMBERSHIP_IMPORT_MAX_ROWS),
}).superRefine((input, ctx) => {
  const seenRows = new Set<number>()
  input.rows.forEach((row, index) => {
    if (seenRows.has(row.rowNumber)) ctx.addIssue({ code: 'custom', path: ['rows', index, 'rowNumber'], message: 'Row numbers must be unique.' })
    seenRows.add(row.rowNumber)
  })
})
export const MembershipImportBatchParamsSchema = z.object({ batchId: z.string().min(1).max(100) })
export const MembershipImportBatchItemSchema = z.object({
  rowNumber: z.number().int().positive(),
  phone: z.string(),
  months: z.number().int().positive(),
  status: z.enum(['pending', 'granted', 'skipped']),
  issue: MembershipImportIssueSchema.optional(),
  currentTierName: z.string().nullable().optional(),
  currentExpiresAt: IsoDateTimeSchema.nullable().optional(),
  grantedExpiresAt: IsoDateTimeSchema.optional(),
})
export const MembershipImportBatchSummarySchema = z.object({
  id: z.string().min(1),
  tierName: z.string(),
  status: z.enum(['processing', 'completed']),
  totalRows: z.number().int().nonnegative(),
  grantedRows: z.number().int().nonnegative(),
  problemRows: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
})
export const MembershipImportBatchSchema = MembershipImportBatchSummarySchema.extend({
  tierId: z.string().nullable(),
  items: z.array(MembershipImportBatchItemSchema).max(MEMBERSHIP_IMPORT_MAX_ROWS),
})
export const MembershipImportBatchListQuerySchema = z.object({ cursor: z.string().max(200).optional() })
export const MembershipImportBatchListSchema = z.object({ items: z.array(MembershipImportBatchSummarySchema).max(20), nextCursor: z.string().optional() })
export const MembershipImportBatchResponseSchema = z.object({ item: MembershipImportBatchSchema })
export type MembershipImportRow = z.infer<typeof MembershipImportRowSchema>
export type MembershipImportIssue = z.infer<typeof MembershipImportIssueSchema>
export type MembershipImportPreviewRow = z.infer<typeof MembershipImportPreviewRowSchema>
export type MembershipImportPreview = z.infer<typeof MembershipImportPreviewSchema>
export type MembershipImportExecute = z.infer<typeof MembershipImportExecuteSchema>
export type MembershipImportBatch = z.infer<typeof MembershipImportBatchSchema>
export type MembershipImportBatchSummary = z.infer<typeof MembershipImportBatchSummarySchema>
export type MembershipImportBatchList = z.infer<typeof MembershipImportBatchListSchema>
