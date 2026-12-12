import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type {
  BillingTrendRange,
  BillingTrendResponse,
  BillingTransactionDetail,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
} from '@mina/contracts/modules/billing'

import {
  getAccountBilling,
  getBillingTransactionDetail,
  getBillingOverview,
  getBillingTrend,
  getBillingTransactions,
  getAccountProfile,
} from '../api/account.client'
import { accountKeys } from '../api/account-keys'

export const useAccountProfile = () =>
  useQuery({
    queryFn: getAccountProfile,
    queryKey: accountKeys.profile(),
  })

export const useAccountBilling = () =>
  useQuery({
    queryFn: getAccountBilling,
    queryKey: accountKeys.billing(),
  })

export const useBillingOverview = () =>
  useQuery({
    queryFn: getBillingOverview,
    queryKey: accountKeys.billingOverview(),
  })

export const useBillingTrend = (range: BillingTrendRange) =>
  useQuery<BillingTrendResponse, Error>({
    queryFn: () => getBillingTrend(range),
    queryKey: accountKeys.billingTrend(range),
  })

export const useBillingTransactions = (query: BillingTransactionsQuery = { limit: 50 }) =>
  useInfiniteQuery<BillingTransactionListResponse, Error, { pages: BillingTransactionListResponse[]; pageParams: Array<string | undefined> }, ReturnType<typeof accountKeys.billingTransactions>, string | undefined>({
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => getBillingTransactions({
      ...query,
      ...(typeof pageParam === 'string' ? { cursor: pageParam } : {}),
    }),
    queryKey: accountKeys.billingTransactions(query),
  })

export const useBillingTransactionDetail = (id: string | undefined) =>
  useQuery<BillingTransactionDetail, Error>({
    enabled: Boolean(id),
    queryFn: () => getBillingTransactionDetail(id ?? ''),
    queryKey: accountKeys.billingTransactionDetail(id ?? ''),
  })
