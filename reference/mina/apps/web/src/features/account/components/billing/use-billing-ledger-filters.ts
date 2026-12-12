import { useMemo, useState } from 'react'
import type { DateRange } from 'react-day-picker'
import type {
  BillingSourceType,
  BillingTransactionType,
  BillingTransactionsQuery,
} from '@mina/contracts/modules/billing'

import { useDebouncedFilter } from '../../../admin/hooks/use-debounced-filter'
import {
  allFilterValue,
  emptyBillingFilters,
  type BillingFilterKey,
  type BillingFilterState,
} from './billing-domain'

export interface BillingLedgerFilters {
  dateRange: DateRange | undefined
  filters: BillingFilterState
  query: BillingTransactionsQuery
  reset(): void
  updateDateRange(value: DateRange | undefined): void
  updateFilter(key: BillingFilterKey, value: string): void
}

const startOfDayIso = (value: Date): string => {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.toISOString()
}

const endOfDayIso = (value: Date): string => {
  const date = new Date(value)
  date.setHours(23, 59, 59, 999)
  return date.toISOString()
}

/**
 * The ledger filter bar's state and the query it produces. Shared by the
 * account's own billing page and the administration console, so a dimension
 * added to one is available to the other rather than drifting between them.
 */
export const useBillingLedgerFilters = (pageSize: number): BillingLedgerFilters => {
  const [filters, setFilters] = useState<BillingFilterState>(emptyBillingFilters)
  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined)
  const debouncedProvider = useDebouncedFilter(filters.provider)
  const debouncedModel = useDebouncedFilter(filters.model)

  const query = useMemo<BillingTransactionsQuery>(() => ({
    limit: pageSize,
    ...(filters.billingMetric ? { billingMetric: filters.billingMetric } : {}),
    ...(filters.createdFrom ? { createdFrom: filters.createdFrom } : {}),
    ...(filters.createdTo ? { createdTo: filters.createdTo } : {}),
    ...(debouncedModel ? { model: debouncedModel } : {}),
    ...(debouncedProvider ? { provider: debouncedProvider } : {}),
    ...(filters.sourceType ? { sourceType: filters.sourceType as BillingSourceType } : {}),
    ...(filters.taskKind ? { taskKind: filters.taskKind } : {}),
    ...(filters.type ? { type: filters.type as BillingTransactionType } : {}),
  }), [
    debouncedModel,
    debouncedProvider,
    filters.billingMetric,
    filters.createdFrom,
    filters.createdTo,
    filters.sourceType,
    filters.taskKind,
    filters.type,
    pageSize,
  ])

  return {
    dateRange,
    filters,
    query,
    reset: () => {
      setDateRange(undefined)
      setFilters(emptyBillingFilters)
    },
    updateDateRange: (value) => {
      setDateRange(value)
      setFilters((current) => ({
        ...current,
        createdFrom: value?.from ? startOfDayIso(value.from) : '',
        createdTo: value?.to ? endOfDayIso(value.to) : '',
      }))
    },
    updateFilter: (key, value) => {
      setFilters((current) => ({ ...current, [key]: value === allFilterValue ? '' : value }))
    },
  }
}
