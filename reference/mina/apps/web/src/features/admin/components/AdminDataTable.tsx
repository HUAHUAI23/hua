import type { ReactNode } from 'react'
import type { ColumnDef, PaginationState, RowData } from '@tanstack/react-table'
import { rowPaginationFeature, tableFeatures, useTable } from '@tanstack/react-table'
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

// Paging is done by the API; the feature carries the state and setters only —
// no paginated row model, which would re-slice a page the server already cut.
const features = tableFeatures({ rowPaginationFeature })

export type AdminTableColumns<TRow extends RowData> = ColumnDef<typeof features, TRow, any>[]

interface AdminDataTableProps<TRow extends RowData> {
  columns: AdminTableColumns<TRow>
  /** Column ids whose header and cells align right, typically numeric ones. */
  alignRightColumnIds?: string[]
  emptyLabel: string
  errorMessage?: string | undefined
  /** Rendered at the right of the header row; the count sits at the left. */
  headerAction?: ReactNode
  isFetching: boolean
  isLoading: boolean
  items: TRow[]
  locale: MinaLocale
  minWidthClassName?: string
  nextLabel: string
  onPaginationChange(value: PaginationState): void
  onRowSelect?(row: TRow): void
  pageLabel(page: string, pageCount: string): string
  pagination: PaginationState
  previousLabel: string
  rowCountLabel: string
  totalCount: number
}

/**
 * The offset-paged table every administration console renders: one header
 * strip with a count, one body that resolves loading, error and empty in that
 * order, and one footer with the page controls. Shared so the three consoles
 * cannot drift into three slightly different tables.
 */
export function AdminDataTable<TRow extends RowData & { id: string }>({
  alignRightColumnIds = [],
  columns,
  emptyLabel,
  errorMessage,
  headerAction,
  isFetching,
  isLoading,
  items,
  locale,
  minWidthClassName = 'min-w-[64rem]',
  nextLabel,
  onPaginationChange,
  onRowSelect,
  pageLabel,
  pagination,
  previousLabel,
  rowCountLabel,
  totalCount,
}: AdminDataTableProps<TRow>) {
  const pageCount = Math.max(1, Math.ceil(totalCount / pagination.pageSize))
  const isRightAligned = (columnId: string): boolean => alignRightColumnIds.includes(columnId)

  const table = useTable({
    columns,
    data: items,
    features,
    getRowId: (row) => row.id,
    manualPagination: true,
    onPaginationChange: (updater) => {
      onPaginationChange(typeof updater === 'function' ? updater(pagination) : updater)
    },
    pageCount,
    state: { pagination },
  })

  return (
    <section className="overflow-hidden bg-surface-container-lowest">
      <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-2">
        <span className="text-xs text-muted-foreground tabular-nums">{rowCountLabel}</span>
        {headerAction}
      </div>

      {isLoading ? (
        <div className="grid gap-2 p-4">
          <Skeleton className="h-12 rounded-md" />
          <Skeleton className="h-12 rounded-md" />
          <Skeleton className="h-12 rounded-md" />
        </div>
      ) : errorMessage ? (
        <div className="px-4 py-12 text-center text-sm text-destructive">{errorMessage}</div>
      ) : items.length === 0 ? (
        <div className="px-4 py-12 text-center text-sm text-foreground-secondary">{emptyLabel}</div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table className={minWidthClassName}>
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow className="hover:bg-transparent" key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <TableHead
                        className={cn(
                          'h-9 px-4 text-xs font-normal tracking-normal text-muted-foreground',
                          isRightAligned(header.column.id) && 'text-right',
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
                  // Clicking anywhere on the row is a mouse convenience; the
                  // keyboard path is the button in the first cell. The row
                  // itself must not be a button — it already contains one, and
                  // a button inside a button is announced as a single control
                  // whose name is the entire row.
                  <TableRow
                    className={cn('transition-colors', onRowSelect && 'cursor-pointer hover:bg-accent')}
                    key={row.id}
                    {...(onRowSelect ? { onClick: () => onRowSelect(row.original) } : {})}
                  >
                    {row.getAllCells().map((cell) => (
                      <TableCell
                        className={cn(
                          'px-4 py-2.5 align-middle text-caption',
                          isRightAligned(cell.column.id) && 'text-right',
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

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2">
            <span className="text-xs text-muted-foreground tabular-nums">
              {pageLabel(
                formatNumber(pagination.pageIndex + 1, locale),
                formatNumber(pageCount, locale),
              )}
            </span>
            <Pagination className="mx-0 w-auto justify-end">
              <PaginationContent>
                <PaginationItem>
                  <Button
                    disabled={pagination.pageIndex === 0 || isFetching}
                    onClick={() => table.previousPage()}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {previousLabel}
                  </Button>
                </PaginationItem>
                <PaginationItem>
                  <Button
                    disabled={pagination.pageIndex + 1 >= pageCount || isFetching}
                    onClick={() => table.nextPage()}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {nextLabel}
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
