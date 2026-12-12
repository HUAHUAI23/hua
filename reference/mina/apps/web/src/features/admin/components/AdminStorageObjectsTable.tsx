import { useMemo } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type { AdminStorageObject } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { MediaPreviewButton } from '../../../components/media/MediaPreviewButton'
import { storageObjectContentUrl } from '../../../lib/media-url'

import { Badge } from '@mina/ui/components/badge'
import { Checkbox } from '@mina/ui/components/checkbox'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminDataTable, type AdminTableColumns } from './AdminDataTable'
import { formatDateTime } from '../domain/admin-user-domain'
import {
  formatBytes,
  mediaKindLabel,
  mediaOriginLabel,
  mediaPurposeLabel,
  mediaStatusLabel,
  storageDeadlineLabel,
  storageLifecycleLabel,
} from '../../storage/domain/storage-domain'

interface AdminStorageObjectsTableProps {
  userId: string
  errorMessage?: string | undefined
  isFetching: boolean
  isLoading: boolean
  items: AdminStorageObject[]
  locale: MinaLocale
  m: WebMessages
  onPaginationChange(value: PaginationState): void
  /** Omitted when the table is read-only, which hides the selection column. */
  onToggleAll?(selected: boolean): void
  onToggleRow?(id: string, selected: boolean): void
  pagination: PaginationState
  selectedIds?: ReadonlySet<string>
  totalBytes: number
  totalCount: number
}

export function AdminStorageObjectsTable({
  userId,
  errorMessage,
  isFetching,
  isLoading,
  items,
  locale,
  m,
  onPaginationChange,
  onToggleAll,
  onToggleRow,
  pagination,
  selectedIds,
  totalBytes,
  totalCount,
}: AdminStorageObjectsTableProps) {
  const selectableIds = useMemo(
    () => items.filter((item) => item.lifecycleState !== 'purged').map((item) => item.id),
    [items],
  )
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds?.has(id))

  const columns = useMemo<AdminTableColumns<AdminStorageObject>>(() => [
    ...(onToggleRow && onToggleAll
      ? [{
          id: 'select',
          cell: ({ row }) => (
            <Checkbox
              aria-label={row.original.storageKey}
              checked={selectedIds?.has(row.original.id) ?? false}
              disabled={row.original.lifecycleState === 'purged'}
              onCheckedChange={(checked) => onToggleRow(row.original.id, checked === true)}
            />
          ),
          header: () => (
            <Checkbox
              aria-label={m.storage_table_object()}
              checked={allSelected}
              onCheckedChange={(checked) => onToggleAll(checked === true)}
            />
          ),
        }] satisfies AdminTableColumns<AdminStorageObject>
      : []),
    {
      accessorKey: 'storageKey',
      cell: ({ row }) => <ObjectCell locale={locale} m={m} object={row.original} userId={userId} />,
      header: m.storage_table_object(),
    },
    {
      accessorKey: 'kind',
      cell: ({ row }) => (
        <span className="text-foreground-secondary">{mediaKindLabel(row.original.kind, m)}</span>
      ),
      header: m.storage_table_kind(),
    },
    {
      accessorKey: 'byteSize',
      cell: ({ row }) => (
        <span className="tabular-nums text-foreground">
          {formatBytes(row.original.byteSize, locale)}
        </span>
      ),
      header: () => <span className="block text-right">{m.storage_table_size()}</span>,
    },
    {
      id: 'origin',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="text-foreground-secondary">{mediaOriginLabel(row.original.origin, m)}</span>
          <span className="text-xs text-muted-foreground">
            {mediaPurposeLabel(row.original.purpose, m)}
          </span>
        </div>
      ),
      header: m.storage_table_origin(),
    },
    {
      accessorKey: 'status',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <Badge
            className={cn(
              'w-fit rounded-md',
              row.original.lifecycleState === 'live'
                ? row.original.status === 'failed'
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : row.original.status === 'uploading'
                    ? 'border-warning/30 bg-warning/10 text-warning'
                    : 'border-border bg-surface-container-high text-foreground-secondary'
                : row.original.lifecycleState === 'trashed'
                  ? 'border-warning/30 bg-warning/10 text-warning'
                  : 'border-border bg-surface-container-high text-foreground-quaternary',
            )}
            variant="outline"
          >
            {row.original.lifecycleState === 'live'
              ? mediaStatusLabel(row.original.status, m)
              : storageLifecycleLabel(row.original.lifecycleState, m)}
          </Badge>
          {storageDeadlineLabel(row.original, m)
            ? <span className="text-xs text-muted-foreground">{storageDeadlineLabel(row.original, m)}</span>
            : null}
        </div>
      ),
      header: m.storage_table_status(),
    },
    {
      accessorKey: 'createdAt',
      cell: ({ row }) => (
        <span className="text-foreground-secondary">
          {formatDateTime(row.original.createdAt, locale) ?? m.admin_user_detail_unknown()}
        </span>
      ),
      header: m.storage_table_created(),
    },
  ], [allSelected, locale, m, onToggleAll, onToggleRow, selectedIds, userId])

  return (
    <AdminDataTable
      alignRightColumnIds={['byteSize']}
      columns={columns}
      emptyLabel={m.storage_table_empty()}
      {...(errorMessage ? { errorMessage } : {})}
      headerAction={isFetching && !isLoading
        ? <span className="text-xs text-muted-foreground">{m.storage_refreshing()}</span>
        : null}
      isFetching={isFetching}
      isLoading={isLoading}
      items={items}
      locale={locale}
      minWidthClassName="min-w-[56rem]"
      nextLabel={m.storage_page_next()}
      onPaginationChange={onPaginationChange}
      pageLabel={(page, pageCount) => m.storage_page_label({ page, pageCount })}
      pagination={pagination}
      previousLabel={m.storage_page_previous()}
      rowCountLabel={m.storage_table_count({
        count: formatNumber(totalCount, locale),
        size: formatBytes(totalBytes, locale),
      })}
      totalCount={totalCount}
    />
  )
}

function ObjectCell({
  userId,
  locale,
  m,
  object,
}: {
  userId: string
  locale: MinaLocale
  m: WebMessages
  object: AdminStorageObject
}) {
  const dimensions = object.width && object.height
    ? m.storage_dimensions({
      height: formatNumber(object.height, locale),
      width: formatNumber(object.width, locale),
    })
    : undefined

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <MediaPreviewButton thumbnail id={object.id} kind={object.kind} title={object.displayName ?? object.storageKey}
        url={storageObjectContentUrl(object.id, userId)} disabled={!['ready', 'deleted'].includes(object.status) || !['live', 'trashed'].includes(object.lifecycleState)} />
      <div className="grid min-w-0 gap-0.5">
        {/* The file's own name reads; the full storage key stays one hover away. */}
        <span className="truncate text-caption text-foreground" title={object.storageKey}>{object.displayName ?? object.storageKey.split('/').at(-1) ?? object.storageKey}</span>
        <span className="truncate text-xs text-muted-foreground">
          {[object.mimeType, dimensions, object.sourceTaskId].filter(Boolean).join(' · ')
            || object.id}
        </span>
      </div>
    </div>
  )
}
