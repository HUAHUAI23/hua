import type { StorageObject } from '@mina/contracts/modules/storage'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { MediaPreviewButton } from '../../../components/media/MediaPreviewButton'
import { storageObjectContentUrl } from '../../../lib/media-url'

import { Badge } from '@mina/ui/components/badge'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import {
  formatBytes,
  mediaKindLabel,
  mediaPurposeLabel,
  storageDeadlineLabel,
  storageObjectLabel,
} from '../domain/storage-domain'

interface StorageObjectListProps {
  emptyLabel: string
  isLoading: boolean
  items: StorageObject[]
  locale: MinaLocale
  m: WebMessages
  onSelect(id: string, selected: boolean): void
  onInspect(id: string): void
  selectedIds: ReadonlySet<string>
}

export function StorageObjectList({
  emptyLabel,
  isLoading,
  items,
  locale,
  m,
  onInspect,
  onSelect,
  selectedIds,
}: StorageObjectListProps) {
  if (isLoading) {
    return (
      <div className="grid gap-px">
        {[0, 1, 2, 3].map((row) => <Skeleton className="h-14 w-full rounded-md" key={row} />)}
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <p className="m-0 rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        {emptyLabel}
      </p>
    )
  }

  return (
    <ul className="m-0 grid list-none gap-1.5 p-0">
      {items.map((object) => {
        const deadline = storageDeadlineLabel(object, m)
        const dimensions = object.width && object.height
          ? m.storage_dimensions({
            height: formatNumber(object.height, locale),
            width: formatNumber(object.width, locale),
          })
          : undefined

        return (
          <li
            className={cn(
              'flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2.5',
              selectedIds.has(object.id) && 'border-primary/40 bg-accent',
            )}
            key={object.id}
          >
            <Checkbox
              aria-label={storageObjectLabel(object)}
              checked={selectedIds.has(object.id)}
              disabled={object.lifecycleState === 'purged'}
              onCheckedChange={(checked) => onSelect(object.id, checked === true)}
            />
            <MediaPreviewButton thumbnail id={object.id} kind={object.kind} title={storageObjectLabel(object)} url={storageObjectContentUrl(object.id)}
              disabled={!['ready', 'deleted'].includes(object.status) || !['live', 'trashed'].includes(object.lifecycleState)} />
            <button
              className="grid min-w-0 flex-1 gap-0.5 text-left"
              onClick={() => onInspect(object.id)}
              type="button"
            >
              <span className="truncate text-sm text-foreground">{storageObjectLabel(object)}</span>
              <span className="truncate text-xs text-muted-foreground">
                {[mediaKindLabel(object.kind, m), mediaPurposeLabel(object.purpose, m), dimensions,
                  object.deletedAt && object.deleteOrigin === 'overage' ? m.account_storage_origin_overage() : undefined]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
            {deadline
              ? (
                  <Badge
                    className={cn(
                      'rounded-md whitespace-nowrap',
                      object.lifecycleState === 'trashed'
                        ? 'border-warning/30 bg-warning/10 text-warning'
                        : 'border-border bg-surface-container-high text-foreground-quaternary',
                    )}
                    variant="outline"
                  >
                    {deadline}
                  </Badge>
                )
              : null}
            <span className="w-20 flex-none text-right text-xs tabular-nums text-foreground-secondary">
              {formatBytes(object.byteSize, locale)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
