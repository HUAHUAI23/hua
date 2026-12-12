import { useMemo } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type { AdminTaskListItem } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Film, Image } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { AdminTaskThumbnail } from './AdminTaskMedia'
import { AdminDataTable, type AdminTableColumns } from './AdminDataTable'
import { formatDateTime } from '../domain/admin-user-domain'
import {
  taskCredentialLabel,
  formatCost,
  formatDuration,
  taskOwnerName,
  taskStatusLabel,
  taskStatusToneClassName,
} from '../domain/admin-task-domain'

interface AdminTasksTableProps {
  errorMessage?: string | undefined
  isFetching: boolean
  isLoading: boolean
  items: AdminTaskListItem[]
  locale: MinaLocale
  m: WebMessages
  onOwnerSelect(item: AdminTaskListItem): void
  onPaginationChange(value: PaginationState): void
  onRowSelect(item: AdminTaskListItem): void
  pagination: PaginationState
  totalCount: number
}

export function AdminTasksTable({
  errorMessage,
  isFetching,
  isLoading,
  items,
  locale,
  m,
  onOwnerSelect,
  onPaginationChange,
  onRowSelect,
  pagination,
  totalCount,
}: AdminTasksTableProps) {
  const columns = useMemo<AdminTableColumns<AdminTaskListItem>>(() => [
    {
      accessorKey: 'prompt',
      cell: ({ row }) => <TaskCell item={row.original} m={m} onOpen={onRowSelect} />,
      header: m.admin_tasks_table_task(),
    },
    {
      id: 'owner',
      cell: ({ row }) => <OwnerCell item={row.original} m={m} onSelect={onOwnerSelect} />,
      header: m.admin_tasks_table_owner(),
    },
    {
      accessorKey: 'status',
      cell: ({ row }) => (
        <div className="grid gap-1">
          <Badge
            className={cn('w-fit rounded-md', taskStatusToneClassName(row.original.status))}
            variant="outline"
          >
            {taskStatusLabel(row.original.status, m)}
          </Badge>
          {row.original.retryCount > 0 ? (
            <span className="text-xs text-muted-foreground">
              {m.admin_tasks_retry_count({ count: formatNumber(row.original.retryCount, locale) })}
            </span>
          ) : null}
        </div>
      ),
      header: m.admin_tasks_table_status(),
    },
    {
      accessorKey: 'model',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="truncate text-foreground-secondary">{row.original.model}</span>
          <span className="truncate text-xs text-muted-foreground">
            {row.original.provider} · {taskCredentialLabel(row.original, m)}
          </span>
        </div>
      ),
      header: m.admin_tasks_table_model(),
    },
    {
      accessorKey: 'actualCost',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span
            className={cn(
              'font-mono tabular-nums',
              row.original.actualCost === undefined ? 'text-muted-foreground' : 'text-foreground',
            )}
          >
            {formatCost(row.original.actualCost ?? row.original.estimatedCost, locale)}
          </span>
          {row.original.actualCost === undefined ? (
            <span className="text-xs text-muted-foreground">
              {m.admin_tasks_estimated_cost({
                amount: formatCost(row.original.estimatedCost, locale) ?? '—',
              })}
            </span>
          ) : null}
        </div>
      ),
      header: () => <span className="block text-right">{m.admin_tasks_table_cost()}</span>,
    },
    {
      accessorKey: 'durationMs',
      cell: ({ row }) => (
        <span className="font-mono tabular-nums text-foreground-secondary">
          {formatDuration(row.original.durationMs, locale) ?? m.admin_user_detail_unknown()}
        </span>
      ),
      header: () => <span className="block text-right">{m.admin_tasks_table_duration()}</span>,
    },
    {
      accessorKey: 'createdAt',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="text-foreground-secondary">
            {formatDateTime(row.original.createdAt, locale) ?? m.admin_user_detail_unknown()}
          </span>
          {row.original.outputCount > 0 ? (
            <span className="text-xs text-muted-foreground">
              {m.admin_tasks_outputs_count({ count: formatNumber(row.original.outputCount, locale) })}
            </span>
          ) : null}
        </div>
      ),
      header: m.admin_tasks_table_created(),
    },
  ], [locale, m, onOwnerSelect, onRowSelect])

  return (
    <AdminDataTable
      alignRightColumnIds={['actualCost', 'durationMs']}
      columns={columns}
      emptyLabel={m.admin_tasks_table_empty()}
      {...(errorMessage ? { errorMessage } : {})}
      headerAction={isFetching && !isLoading
        ? <span className="text-xs text-muted-foreground">{m.admin_tasks_refreshing()}</span>
        : null}
      isFetching={isFetching}
      isLoading={isLoading}
      items={items}
      locale={locale}
      minWidthClassName="min-w-[72rem]"
      nextLabel={m.admin_tasks_page_next()}
      onPaginationChange={onPaginationChange}
      onRowSelect={onRowSelect}
      pageLabel={(page, pageCount) => m.admin_tasks_page_label({ page, pageCount })}
      pagination={pagination}
      previousLabel={m.admin_tasks_page_previous()}
      rowCountLabel={m.admin_tasks_table_count({ total: formatNumber(totalCount, locale) })}
      totalCount={totalCount}
    />
  )
}

function TaskCell({
  item,
  m,
  onOpen,
}: {
  item: AdminTaskListItem
  m: WebMessages
  onOpen(item: AdminTaskListItem): void
}) {
  const Icon = item.kind === 'video_generation' ? Film : Image

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {/*
        What the run produced, in the row itself: an operator scanning a page of
        tasks reads a picture far faster than a prompt, and a missing thumbnail
        is itself a signal that the task made nothing.
      */}
      {item.preview ? (
        <AdminTaskThumbnail
          kind={item.preview.kind}
          resourceId={item.preview.resourceId}
          taskId={item.id}
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-10 flex-none items-center justify-center rounded-md bg-surface-container-high text-foreground-quaternary"
        >
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
      )}
      <button
        className="grid min-w-0 gap-0.5 rounded-sm border-0 bg-transparent p-0 text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        onClick={(event) => {
          event.stopPropagation()
          onOpen(item)
        }}
        type="button"
      >
        <span className="max-w-[28rem] truncate text-sm text-foreground">
          {item.prompt || m.admin_tasks_detail_unknown()}
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground">{item.id}</span>
      </button>
    </div>
  )
}

/**
 * The owner is a filter, not just a label: an operator reading one expensive
 * run almost always wants that account's other runs next.
 */
function OwnerCell({
  item,
  m,
  onSelect,
}: {
  item: AdminTaskListItem
  m: WebMessages
  onSelect(item: AdminTaskListItem): void
}) {
  const name = taskOwnerName(item.owner, m)

  return (
    <button
      aria-label={`${m.admin_tasks_detail_filter_owner()}: ${name}`}
      className="flex min-w-0 items-center gap-2 rounded-sm border-0 bg-transparent p-0 text-left transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
      onClick={(event) => {
        event.stopPropagation()
        onSelect(item)
      }}
      type="button"
    >
      <span
        aria-hidden="true"
        className="flex size-6 flex-none items-center justify-center rounded-full text-micro font-medium text-white"
        style={{ backgroundColor: presenceColorForKey(item.owner.userId ?? item.owner.accountId) }}
      >
        {name.slice(0, 2).toUpperCase()}
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate text-sm text-foreground-secondary">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{item.owner.email ?? item.owner.accountId}</span>
      </span>
    </button>
  )
}
