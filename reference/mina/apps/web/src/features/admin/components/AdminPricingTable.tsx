import { useMemo } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type { AdminPricingRule } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Copy, MoreHorizontal, Pencil, Trash2, TriangleAlert } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminDataTable, type AdminTableColumns } from './AdminDataTable'
import { formatDateTime } from '../domain/admin-user-domain'
import {
  formatUnitPrice,
  pricingKindLabel,
  pricingMetricLabel,
  pricingStateLabel,
  pricingStateToneClassName,
  tierValueLabel,
} from '../domain/admin-pricing-domain'

export type AdminPricingAction = 'delete' | 'duplicate' | 'edit'

interface AdminPricingTableProps {
  errorMessage?: string
  isFetching: boolean
  isLoading: boolean
  items: AdminPricingRule[]
  locale: MinaLocale
  m: WebMessages
  onAction(action: AdminPricingAction, rule: AdminPricingRule): void
  onPaginationChange(value: PaginationState): void
  pagination: PaginationState
  totalCount: number
}

export function AdminPricingTable({
  errorMessage,
  isFetching,
  isLoading,
  items,
  locale,
  m,
  onAction,
  onPaginationChange,
  pagination,
  totalCount,
}: AdminPricingTableProps) {
  const columns = useMemo<AdminTableColumns<AdminPricingRule>>(() => [
    {
      accessorKey: 'model',
      cell: ({ row }) => <ModelCell m={m} rule={row.original} />,
      header: m.admin_pricing_table_model(),
    },
    {
      accessorKey: 'pricingKey',
      cell: ({ row }) => (
        <span className={cn('text-sm', row.original.pricingKey ? 'text-foreground' : 'text-muted-foreground')}>
          {tierValueLabel(row.original.pricingKey, m, row.original.taskKind)}
        </span>
      ),
      header: m.admin_pricing_table_tier(),
    },
    {
      accessorKey: 'billingMetric',
      cell: ({ row }) => (
        <span className="text-sm text-foreground-secondary">
          {pricingMetricLabel(row.original.billingMetric, m)}
        </span>
      ),
      header: m.admin_pricing_table_metric(),
    },
    {
      accessorKey: 'unitPrice',
      cell: ({ row }) => (
        <span className="tabular-nums font-medium text-foreground">
          {formatUnitPrice(row.original.unitPrice, locale)}
        </span>
      ),
      header: () => <span className="block text-right">{m.admin_pricing_table_price()}</span>,
    },
    {
      id: 'window',
      cell: ({ row }) => <WindowCell locale={locale} m={m} rule={row.original} />,
      header: m.admin_pricing_table_window(),
    },
    {
      accessorKey: 'priority',
      cell: ({ row }) => (
        <span className="tabular-nums text-foreground-secondary">{row.original.priority}</span>
      ),
      header: () => <span className="block text-right">{m.admin_pricing_table_priority()}</span>,
    },
    {
      accessorKey: 'state',
      // Most rules are in force; that reads as a quiet dot, and only scheduled or expired ones get a badge.
      cell: ({ row }) => row.original.state === 'active'
        ? <span className="flex items-center gap-1.5 text-xs text-foreground-secondary"><span aria-hidden="true" className="size-1.5 rounded-full bg-success" />{pricingStateLabel('active', m)}</span>
        : (
          <Badge
            className={cn('rounded-md', pricingStateToneClassName(row.original.state))}
            variant="outline"
          >
            {pricingStateLabel(row.original.state, m)}
          </Badge>
        ),
      header: m.admin_pricing_table_state(),
    },
    {
      id: 'actions',
      cell: ({ row }) => <RowActions m={m} onAction={onAction} rule={row.original} />,
      header: () => <span className="sr-only">{m.admin_pricing_table_actions()}</span>,
    },
  ], [locale, m, onAction])

  return (
    <AdminDataTable
      alignRightColumnIds={['unitPrice', 'priority']}
      columns={columns}
      emptyLabel={m.admin_pricing_table_empty()}
      {...(errorMessage ? { errorMessage } : {})}
      headerAction={isFetching && !isLoading
        ? <span className="text-xs text-muted-foreground">{m.admin_pricing_refreshing()}</span>
        : null}
      isFetching={isFetching}
      isLoading={isLoading}
      items={items}
      locale={locale}
      minWidthClassName="min-w-[60rem]"
      nextLabel={m.admin_pricing_page_next()}
      onPaginationChange={onPaginationChange}
      onRowSelect={(rule) => onAction('edit', rule)}
      pageLabel={(page, pageCount) => m.admin_pricing_page_label({ page, pageCount })}
      pagination={pagination}
      previousLabel={m.admin_pricing_page_previous()}
      rowCountLabel={m.admin_pricing_table_count({ total: formatNumber(totalCount, locale) })}
      totalCount={totalCount}
    />
  )
}

/**
 * The model's own name on top, its provider and id underneath. A rule written
 * against a model no adapter implements is called out here rather than in the
 * state column: it is not scheduled or ended, it simply never applies.
 */
function ModelCell({ m, rule }: { m: WebMessages; rule: AdminPricingRule }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium text-foreground">{rule.displayName ?? rule.model}</span>
        {rule.registered ? null : (
          <span
            className="flex shrink-0 items-center gap-1 text-xs text-warning"
            title={m.admin_pricing_unregistered_hint()}
          >
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            {m.admin_pricing_unregistered()}
          </span>
        )}
      </div>
      <span className="truncate text-xs text-muted-foreground">
        {pricingKindLabel(rule.taskKind, m)} · <span className="font-mono">{rule.provider}/{rule.model}</span>
      </span>
    </div>
  )
}

function WindowCell({
  locale,
  m,
  rule,
}: {
  locale: MinaLocale
  m: WebMessages
  rule: AdminPricingRule
}) {
  const from = formatDateTime(rule.activeFrom, locale)
  const to = formatDateTime(rule.activeTo, locale)

  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-foreground-secondary">
        {from ? m.admin_pricing_window_from({ date: from }) : m.admin_pricing_window_now()}
      </span>
      <span className="text-xs text-muted-foreground">
        {to ? m.admin_pricing_window_until({ date: to }) : m.admin_pricing_window_forever()}
      </span>
    </div>
  )
}

function RowActions({
  m,
  onAction,
  rule,
}: {
  m: WebMessages
  onAction(action: AdminPricingAction, rule: AdminPricingRule): void
  rule: AdminPricingRule
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={m.admin_pricing_action_menu()}
          className="ml-auto"
          onClick={(event) => event.stopPropagation()}
          size="icon"
          type="button"
          variant="ghost"
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48 p-1" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('edit', rule)}>
          <Pencil aria-hidden="true" />
          {m.admin_pricing_action_edit()}
        </DropdownMenuItem>
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('duplicate', rule)}>
          <Copy aria-hidden="true" />
          {m.admin_pricing_action_duplicate()}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={cn(actionItemClassName, 'text-destructive focus:text-destructive')}
          onSelect={() => onAction('delete', rule)}
        >
          <Trash2 aria-hidden="true" />
          {m.admin_pricing_action_delete()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const actionItemClassName =
  'h-8 cursor-pointer gap-2 rounded-sm px-2 text-sm text-foreground-secondary focus:bg-accent focus:text-foreground'
