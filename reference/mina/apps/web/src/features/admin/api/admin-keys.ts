import type {
  AdminPricingRuleListQuery,
  AdminStorageObjectListQuery,
  AdminTaskAggregateQuery,
  AdminTaskListQuery,
  AdminUserListQuery,
} from '@mina/contracts/modules/admin'
import type { BillingTransactionsQuery, BillingTrendRange } from '@mina/contracts/modules/billing'

export const adminKeys = {
  all: ['admin'] as const,
  billing: () => [...adminKeys.all, 'billing'] as const,
  billingOverview: (userId: string) => [...adminKeys.billing(), 'overview', userId] as const,
  billingTransactionDetail: (userId: string, transactionId: string) =>
    [...adminKeys.billing(), 'transaction', userId, transactionId] as const,
  billingTransactions: (userId: string, query: BillingTransactionsQuery) =>
    [...adminKeys.billing(), 'transactions', userId, query] as const,
  billingTrend: (userId: string, range: BillingTrendRange) =>
    [...adminKeys.billing(), 'trend', userId, range] as const,
  impersonationLinks: (userId: string) => [...adminKeys.users(), 'impersonation', userId] as const,
  pricing: () => [...adminKeys.all, 'pricing'] as const,
  pricingModels: () => [...adminKeys.pricing(), 'models'] as const,
  pricingRules: (query: AdminPricingRuleListQuery) => [...adminKeys.pricing(), 'rules', query] as const,
  storage: () => [...adminKeys.all, 'storage'] as const,
  storageObjects: (userId: string, query: AdminStorageObjectListQuery) =>
    [...adminKeys.storage(), 'objects', userId, query] as const,
  storageOverview: (userId: string) => [...adminKeys.storage(), 'overview', userId] as const,
  storageCleanupPreview: (userId: string | undefined) =>
    [...adminKeys.storage(), 'cleanup', 'preview', userId ?? 'platform'] as const,
  storageCleanupRuns: () => [...adminKeys.storage(), 'cleanup', 'runs'] as const,
  storagePolicy: () => [...adminKeys.storage(), 'policy'] as const,
  taskAggregate: (query: AdminTaskAggregateQuery) => [...adminKeys.tasks(), 'aggregate', query] as const,
  taskDetail: (taskId: string) => [...adminKeys.tasks(), 'detail', taskId] as const,
  taskList: (query: AdminTaskListQuery) => [...adminKeys.tasks(), 'list', query] as const,
  tasks: () => [...adminKeys.all, 'tasks'] as const,
  userDetail: (userId: string) => [...adminKeys.users(), 'detail', userId] as const,
  userList: (query: AdminUserListQuery) => [...adminKeys.users(), 'list', query] as const,
  users: () => [...adminKeys.all, 'users'] as const,
}
