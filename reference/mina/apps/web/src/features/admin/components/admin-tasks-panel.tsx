import { useEffect, useMemo, useState } from 'react'
import type { DateRange } from 'react-day-picker'
import type { PaginationState } from '@tanstack/react-table'
import type {
  AdminTaskAggregateQuery,
  AdminTaskListItem,
  AdminTaskListQuery,
} from '@mina/contracts/modules/admin'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { TaskKind, TaskMode, TaskStatus } from '@mina/contracts/modules/tasks'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAdminTaskAggregate, useAdminTaskDetail, useAdminTasks } from '../hooks/use-admin-tasks'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import {
  allFilterValue,
  emptyAdminTaskFilters,
  taskOwnerName,
  type AdminTaskFilterKey,
  type AdminTaskFilterState,
} from '../domain/admin-task-domain'
import { AdminPageShell } from './AdminPageShell'
import { AdminTaskAggregatePanel } from './AdminTaskAggregatePanel'
import { AdminTaskDetailSheet } from './AdminTaskDetailSheet'
import { AdminTaskFilters } from './AdminTaskFilters'
import { AdminTasksTable } from './AdminTasksTable'

const pageSize = 25

interface AdminTasksPanelProps {
  onOpenBilling(userId: string): void
}

/**
 * The platform task console. One filter drives both the page of rows and the
 * aggregation above it, and every facet in that aggregation writes back into
 * the same filter — so narrowing by status, then by model, then by account is
 * three clicks rather than three queries.
 */
export function AdminTasksPanel({ onOpenBilling }: AdminTasksPanelProps) {
  const { locale, messages: m } = useI18n()
  const [filters, setFilters] = useState<AdminTaskFilterState>(emptyAdminTaskFilters)
  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined)
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [selectedTask, setSelectedTask] = useState<AdminTaskListItem | undefined>(undefined)
  const [ownerLabel, setOwnerLabel] = useState<string | undefined>(undefined)
  const debouncedSearch = useDebouncedFilter(filters.search)
  const debouncedProvider = useDebouncedFilter(filters.provider)
  const debouncedModel = useDebouncedFilter(filters.model)

  // The aggregation answers the same question the table does, minus paging, so
  // walking through pages must not re-run it.
  const aggregateQuery = useMemo<AdminTaskAggregateQuery>(() => ({
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(Number(filters.costMax) > 0 ? { costMax: Number(filters.costMax) } : {}),
    ...(Number(filters.costMin) > 0 ? { costMin: Number(filters.costMin) } : {}),
    ...(filters.createdFrom ? { createdFrom: filters.createdFrom } : {}),
    ...(filters.createdTo ? { createdTo: filters.createdTo } : {}),
    ...(filters.credentialSource ? { credentialSource: filters.credentialSource as CredentialSource } : {}),
    ...(filters.kind ? { kind: filters.kind as TaskKind } : {}),
    ...(filters.mode ? { mode: filters.mode as TaskMode } : {}),
    ...(debouncedModel ? { model: debouncedModel } : {}),
    ...(debouncedProvider ? { provider: debouncedProvider } : {}),
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(filters.status ? { status: filters.status as TaskStatus } : {}),
    ...(filters.userId ? { userId: filters.userId } : {}),
  }), [
    debouncedModel,
    debouncedProvider,
    debouncedSearch,
    filters.accountId,
    filters.costMax,
    filters.costMin,
    filters.createdFrom,
    filters.createdTo,
    filters.credentialSource,
    filters.kind,
    filters.mode,
    filters.status,
    filters.userId,
  ])

  const listQuery = useMemo<AdminTaskListQuery>(() => ({
    ...aggregateQuery,
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    sort: filters.sort,
  }), [aggregateQuery, filters.sort, pagination.pageIndex, pagination.pageSize])

  const tasksQuery = useAdminTasks(listQuery)
  const aggregate = useAdminTaskAggregate(aggregateQuery)
  const detailQuery = useAdminTaskDetail(selectedTask?.id)

  // A narrowed filter can leave the operator past the last page of the new
  // result. The sort is deliberately excluded: reordering keeps the page.
  useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
  }, [aggregateQuery])

  const updateFilter = (key: AdminTaskFilterKey, value: string) => {
    setFilters((current) => ({ ...current, [key]: value === allFilterValue ? '' : value }))
    if (key === 'accountId' || key === 'userId') {
      setOwnerLabel(undefined)
    }
  }

  const updateDateRange = (value: DateRange | undefined) => {
    setDateRange(value)
    setFilters((current) => ({
      ...current,
      createdFrom: value?.from ? startOfDayIso(value.from) : '',
      createdTo: value?.to ? endOfDayIso(value.to) : '',
    }))
  }

  const pinOwner = (item: AdminTaskListItem) => {
    setFilters((current) => ({
      ...current,
      accountId: '',
      userId: item.owner.userId ?? '',
      ...(item.owner.userId ? {} : { accountId: item.owner.accountId }),
    }))
    setOwnerLabel(taskOwnerName(item.owner, m))
  }

  const clearOwner = () => {
    setFilters((current) => ({ ...current, accountId: '', userId: '' }))
    setOwnerLabel(undefined)
  }

  return (
    <AdminPageShell description={m.admin_tasks_description()} title={m.admin_tasks_title()}>
      <AdminTaskAggregatePanel
        aggregate={aggregate.data}
        {...(aggregate.isError
          ? { errorMessage: getErrorMessage(aggregate.error, m.admin_tasks_summary_error()) }
          : {})}
        isLoading={aggregate.isLoading}
        locale={locale}
        m={m}
        onApplyFacet={(key, value) => {
          updateFilter(key, value)
          if (key === 'accountId') {
            setOwnerLabel(
              aggregate.data?.byAccount.find((bucket) => bucket.key === value)?.label ?? value,
            )
          }
        }}
      />

      <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
        <AdminTaskFilters
          dateRange={dateRange}
          filters={filters}
          locale={locale}
          m={m}
          onClearOwner={clearOwner}
          onDateRangeChange={updateDateRange}
          onReset={() => {
            setDateRange(undefined)
            setFilters(emptyAdminTaskFilters)
            setOwnerLabel(undefined)
          }}
          onUpdate={updateFilter}
          {...(ownerLabel ? { ownerLabel } : {})}
        />

        <AdminTasksTable
          {...(tasksQuery.isError
            ? { errorMessage: getErrorMessage(tasksQuery.error, m.admin_tasks_table_error()) }
            : {})}
          isFetching={tasksQuery.isFetching}
          isLoading={tasksQuery.isLoading}
          items={tasksQuery.data?.items ?? []}
          locale={locale}
          m={m}
          onOwnerSelect={pinOwner}
          onPaginationChange={setPagination}
          onRowSelect={setSelectedTask}
          pagination={pagination}
          totalCount={tasksQuery.data?.totalCount ?? 0}
        />
      </section>

      <AdminTaskDetailSheet
        detail={detailQuery.data}
        {...(detailQuery.isError
          ? { errorMessage: getErrorMessage(detailQuery.error, m.admin_tasks_detail_error()) }
          : {})}
        isLoading={detailQuery.isLoading}
        item={selectedTask}
        locale={locale}
        m={m}
        onOpenBilling={onOpenBilling}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedTask(undefined)
          }
        }}
      />
    </AdminPageShell>
  )
}

function startOfDayIso(value: Date): string {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.toISOString()
}

function endOfDayIso(value: Date): string {
  const date = new Date(value)
  date.setHours(23, 59, 59, 999)
  return date.toISOString()
}
