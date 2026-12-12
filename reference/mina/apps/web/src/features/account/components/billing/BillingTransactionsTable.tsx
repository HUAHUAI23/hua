import { useMemo } from 'react'
import type { ColumnDef, PaginationState } from '@tanstack/react-table'
import { rowPaginationFeature, tableFeatures, useTable } from '@tanstack/react-table'
import type { BillingTransaction } from '@mina/contracts/modules/billing'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from '@mina/ui/components/pagination'
import { Skeleton } from '@mina/ui/components/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@mina/ui/components/table'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../../lib/i18n-messages'
import {
  billingMetricLabel,
  billingTokensBrief,
  billingTransactionDetailLabel,
  formatSignedAmount,
  formatTransactionTime,
  taskKindLabel,
  transactionTypeLabel,
} from './billing-domain'

// Pagination is served by the API, so the feature is registered for its state
// and setters only — no paginated row model, which would re-slice server pages.
const features = tableFeatures({ rowPaginationFeature })

interface BillingTransactionsTableProps {
  canNextPage: boolean
  canPreviousPage: boolean
  errorMessage?: string
  isFetching: boolean
  isLoading: boolean
  items: BillingTransaction[]
  locale: MinaLocale
  m: WebMessages
  nameOf(model: string): string
  onNextPage(): void
  onPreviousPage(): void
  onRowSelect(item: BillingTransaction): void
  pageCount: number
  pagination: PaginationState
  setPagination(value: PaginationState): void
}

export function BillingTransactionsTable({
  canNextPage,
  canPreviousPage,
  errorMessage,
  isFetching,
  isLoading,
  items,
  locale,
  m,
  nameOf,
  onNextPage,
  onPreviousPage,
  onRowSelect,
  pageCount,
  pagination,
  setPagination,
}: BillingTransactionsTableProps) {
  const columns = useMemo<ColumnDef<typeof features, BillingTransaction, any>[]>(() => [
    {
      accessorKey: 'createdAt',
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-caption text-muted-foreground tabular-nums">
          {formatTransactionTime(row.original.createdAt, locale)}
        </span>
      ),
      header: m.account_billing_table_time(),
    },
    {
      accessorKey: 'type',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="text-caption font-medium text-foreground">{transactionTypeLabel(row.original.type, m)}</span>
          <span className="text-xs text-muted-foreground">{billingTokensBrief(row.original, locale, m) ?? billingTransactionDetailLabel(row.original, m)}</span>
        </div>
      ),
      header: m.account_billing_table_type(),
    },
    {
      id: 'dimensions',
      cell: ({ row }) => {
        const facts = [
          row.original.taskKind ? taskKindLabel(row.original.taskKind, m) : undefined,
          row.original.provider,
          row.original.billingMetric ? billingMetricLabel(row.original.billingMetric, m) : undefined,
        ].filter(Boolean).join(' · ')
        return (
          <div className="grid max-w-[26rem] min-w-0 gap-0.5">
            {row.original.model ? <span className="truncate text-caption text-foreground" title={row.original.model}>{nameOf(row.original.model)}</span> : null}
            {facts ? <span className="truncate text-xs text-muted-foreground">{facts}</span> : null}
            {!row.original.model && !facts ? <span className="text-xs text-foreground-quaternary">—</span> : null}
          </div>
        )
      },
      header: m.account_billing_table_dimensions(),
    },
    {
      accessorKey: 'amount',
      cell: ({ row }) => (
        <span className={cn('text-caption font-medium tabular-nums', row.original.amount < 0 ? 'text-foreground' : 'text-success')}>
          {formatSignedAmount(row.original.amount, locale)}
        </span>
      ),
      header: () => <span className="block text-right">{m.account_billing_table_amount()}</span>,
    },
    {
      accessorKey: 'balanceAfter',
      cell: ({ row }) => (
        <span className="text-caption text-muted-foreground tabular-nums">
          {formatNumber(row.original.balanceAfter, locale)}
        </span>
      ),
      header: () => <span className="block text-right">{m.account_billing_table_balance()}</span>,
    },
  ], [locale, m, nameOf])

  const table = useTable({
    columns,
    data: items,
    features,
    getRowId: (row) => row.id,
    manualPagination: true,
    onPaginationChange: (updater) => {
      const next = typeof updater === 'function' ? updater(pagination) : updater
      setPagination(next)
    },
    pageCount,
    state: { pagination },
  })

  return (
    <section className="overflow-hidden">
      {isLoading ? (
        <div className="grid gap-2 p-4">
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 rounded-md" />
        </div>
      ) : errorMessage ? (
        <div className="px-4 py-12 text-center text-sm text-destructive">{errorMessage}</div>
      ) : items.length === 0 ? (
        <div className="px-4 py-12 text-center text-sm text-foreground-secondary">
          {m.account_billing_transactions_empty()}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table className="min-w-[56rem]">
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow className="hover:bg-transparent" key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <TableHead
                        className={cn(
                          'h-9 px-4 text-xs font-normal text-muted-foreground',
                          isRightAlignedColumn(header.column.id) && 'text-right',
                        )}
                        key={header.id}
                      >
                        {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow
                    className="cursor-pointer transition-colors hover:bg-accent"
                    key={row.id}
                    onClick={() => onRowSelect(row.original)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onRowSelect(row.original)
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    {row.getAllCells().map((cell) => (
                      <TableCell
                        className={cn(
                          'px-4 py-2.5 align-middle',
                          isRightAlignedColumn(cell.column.id) && 'text-right',
                        )}
                        key={cell.id}
                      >
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            <span className="text-xs text-muted-foreground">
              {m.account_billing_page_label({
                page: formatNumber(pagination.pageIndex + 1, locale),
              })}
            </span>
            <Pagination className="mx-0 w-auto justify-end">
              <PaginationContent>
                <PaginationItem>
                  <Button
                    disabled={!canPreviousPage || isFetching}
                    onClick={onPreviousPage}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {m.account_billing_page_previous()}
                  </Button>
                </PaginationItem>
                <PaginationItem>
                  <Button
                    disabled={!canNextPage || isFetching}
                    onClick={onNextPage}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {m.account_billing_page_next()}
                  </Button>
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          </div>
        </>
      )}
    </section>
  )
}

function isRightAlignedColumn(columnId: string): boolean {
  return columnId === 'amount' || columnId === 'balanceAfter'
}
