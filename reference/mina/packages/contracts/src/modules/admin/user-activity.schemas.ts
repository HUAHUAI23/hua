import { z } from 'zod'

const DateSchema = z.iso.date()

export const UserActivityRangeSchema = z.enum(['7d', '30d', '90d', 'custom'])

export const UserActivityQuerySchema = z.object({
  range: UserActivityRangeSchema.default('30d'),
  from: DateSchema.optional(),
  to: DateSchema.optional(),
}).superRefine((value, context) => {
  if (value.range === 'custom') {
    if (!value.from || !value.to) context.addIssue({ code: 'custom', path: ['from'], message: 'Custom range requires both dates.' })
    else {
      const days = (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 + 1
      if (days < 1 || days > 90) context.addIssue({ code: 'custom', path: ['to'], message: 'Date range must be at most 90 days.' })
    }
  }
})

export const UserActivityUserQuerySchema = z.object({
  from: DateSchema,
  to: DateSchema,
  q: z.string().trim().max(64).optional(),
  cursor: z.string().max(256).optional(),
  sort: z.enum(['lastActiveAt', 'activeDays', 'imageTasks', 'videoTasks', 'aiCalls', 'recharge30dAmount']).default('recharge30dAmount'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(50).default(50),
}).superRefine((value, context) => {
  const days = (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 + 1
  if (days < 1 || days > 90) context.addIssue({ code: 'custom', path: ['to'], message: 'Date range must be at most 90 days.' })
})

const UserActivityTrendPointSchema = z.object({
  date: DateSchema,
  websiteVisitors: z.number().int().nonnegative(),
  activeUsers: z.number().int().nonnegative(),
  newUsers: z.number().int().nonnegative(),
})

export const UserActivityOverviewSchema = z.object({
  asOf: z.iso.datetime(),
  from: DateSchema,
  to: DateSchema,
  timeZone: z.literal('UTC'),
  summary: z.object({
    websiteVisitors: z.number().int().nonnegative(),
    activeUsers: z.number().int().nonnegative(),
    newUsers: z.number().int().nonnegative(),
    visitorToUseRate: z.number().min(0).max(1).nullable(),
    imageTasks: z.number().int().nonnegative(),
    videoTasks: z.number().int().nonnegative(),
    succeededTasks: z.number().int().nonnegative(),
    totalTasks: z.number().int().nonnegative(),
    taskSuccessRate: z.number().min(0).max(1).nullable(),
    aiCalls: z.number().int().nonnegative(),
    rechargeAmount: z.number().nonnegative(),
    rechargeCurrency: z.string().min(1),
    rechargeUsers: z.number().int().nonnegative(),
  }),
  trend: z.array(UserActivityTrendPointSchema).max(90),
})

export const UserActivityOverviewResponseSchema = z.object({ item: UserActivityOverviewSchema })

export const UserActivityUserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  lastActiveAt: z.iso.datetime().nullable(),
  activeDays: z.number().int().nonnegative(),
  imageTasks: z.number().int().nonnegative(),
  videoTasks: z.number().int().nonnegative(),
  aiCalls: z.number().int().nonnegative(),
  recharge30dAmount: z.number().nonnegative(),
})

export const UserActivityUsersResponseSchema = z.object({
  asOf: z.iso.datetime(),
  items: z.array(UserActivityUserSchema).max(50),
  nextCursor: z.string().optional(),
})

export const UserActivityVisitReportResponseSchema = z.object({ recorded: z.boolean() })
export const UserActivityVisitQuerySchema = z.object({ date: DateSchema.optional() })
export const UserActivityVisitUserSchema = z.object({
  id: z.string().min(1), name: z.string().min(1), email: z.string().nullable(), phone: z.string().nullable(),
  firstVisitedAt: z.iso.datetime(),
})
export const UserActivityVisitUsersQuerySchema = z.object({
  date: DateSchema, q: z.string().trim().max(64).optional(), cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
})
export const UserActivityVisitUsersResponseSchema = z.object({
  date: DateSchema, items: z.array(UserActivityVisitUserSchema).max(50), nextCursor: z.string().optional(),
})

export type UserActivityQuery = z.input<typeof UserActivityQuerySchema>
export type UserActivityOverview = z.infer<typeof UserActivityOverviewSchema>
export type UserActivityOverviewResponse = z.infer<typeof UserActivityOverviewResponseSchema>
export type UserActivityUserQuery = z.infer<typeof UserActivityUserQuerySchema>
export type UserActivityUsersResponse = z.infer<typeof UserActivityUsersResponseSchema>
export type UserActivityVisitUsersQuery = z.infer<typeof UserActivityVisitUsersQuerySchema>
export type UserActivityVisitUsersResponse = z.infer<typeof UserActivityVisitUsersResponseSchema>
export type UserActivityVisitReportResponse = z.infer<typeof UserActivityVisitReportResponseSchema>
