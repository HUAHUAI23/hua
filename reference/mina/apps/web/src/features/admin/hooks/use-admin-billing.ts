import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { AdminUserBillingOverview } from '@mina/contracts/modules/admin'
import type {
  BillingTransactionDetail,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
  BillingTrendRange,
  BillingTrendResponse,
} from '@mina/contracts/modules/billing'

import {
  getAdminUserBillingOverview,
  getAdminUserBillingTransactionDetail,
  getAdminUserBillingTrend,
  listAdminUserBillingTransactions,
} from '../api/admin.client'
import { adminKeys } from '../api/admin-keys'

/**
 * The account billing reads, addressed by the user an administrator picked
 * rather than by the signed-in account. Every hook stays disabled until a user
 * is chosen, so the empty state costs no request.
 */
export const useAdminUserBillingOverview = (userId: string | undefined) =>
  useQuery<AdminUserBillingOverview, Error>({
    enabled: Boolean(userId),
    queryFn: () => getAdminUserBillingOverview(userId ?? ''),
    queryKey: adminKeys.billingOverview(userId ?? ''),
  })

export const useAdminUserBillingTrend = (userId: string | undefined, range: BillingTrendRange) =>
  useQuery<BillingTrendResponse, Error>({
    enabled: Boolean(userId),
    queryFn: () => getAdminUserBillingTrend(userId ?? '', range),
    queryKey: adminKeys.billingTrend(userId ?? '', range),
  })

export const useAdminUserBillingTransactions = (
  userId: string | undefined,
  query: BillingTransactionsQuery,
) =>
  useInfiniteQuery<
    BillingTransactionListResponse,
    Error,
    { pages: BillingTransactionListResponse[]; pageParams: Array<string | undefined> },
    ReturnType<typeof adminKeys.billingTransactions>,
    string | undefined
  >({
    enabled: Boolean(userId),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listAdminUserBillingTransactions(userId ?? '', {
      ...query,
      ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}),
    }),
    queryKey: adminKeys.billingTransactions(userId ?? '', query),
  })

export const useAdminUserBillingTransactionDetail = (
  userId: string | undefined,
  transactionId: string | undefined,
) =>
  useQuery<BillingTransactionDetail, Error>({
    enabled: Boolean(userId && transactionId),
    queryFn: () => getAdminUserBillingTransactionDetail(userId ?? '', transactionId ?? ''),
    queryKey: adminKeys.billingTransactionDetail(userId ?? '', transactionId ?? ''),
  })
