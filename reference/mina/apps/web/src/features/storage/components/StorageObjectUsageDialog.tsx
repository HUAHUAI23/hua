import type { StorageObject } from '@mina/contracts/modules/storage'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Skeleton } from '@mina/ui/components/skeleton'

import type { WebMessages } from '../../../lib/i18n-messages'
import { useStorageObjectUsage } from '../hooks/use-storage-queries'
import { formatBytes, storageObjectLabel, storageReferenceLabel } from '../domain/storage-domain'

interface StorageObjectUsageDialogProps {
  locale: MinaLocale
  m: WebMessages
  object: StorageObject | undefined
  onOpenChange(open: boolean): void
}

/**
 * What else points at a file, so deleting it is a decision rather than a
 * surprise. Canvas nodes keep their media references inside collaborative
 * documents rather than in a table, so the dialog says they may exist instead
 * of implying the list is exhaustive.
 */
export function StorageObjectUsageDialog({ locale, m, object, onOpenChange }: StorageObjectUsageDialogProps) {
  const usageQuery = useStorageObjectUsage(object?.id)

  return (
    <Dialog onOpenChange={onOpenChange} open={Boolean(object)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{object ? storageObjectLabel(object) : ''}</DialogTitle>
          <DialogDescription>
            {object ? `${formatBytes(object.byteSize, locale)} · ${object.mimeType ?? object.kind}` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2">
          <h3 className="m-0 text-caption font-semibold text-foreground">{m.account_storage_usage_title()}</h3>
          {usageQuery.isLoading
            ? <Skeleton className="h-16 w-full rounded-md" />
            : usageQuery.data && usageQuery.data.references.length > 0
              ? (
                  <ul className="m-0 grid list-none gap-1 p-0">
                    {usageQuery.data.references.map((reference) => (
                      <li className="flex items-center justify-between gap-3 rounded-md bg-surface-container-high px-3 py-2 text-sm" key={reference.surface}>
                        <span className="text-foreground">
                          {m.account_storage_usage_count({
                            count: formatNumber(reference.count, locale),
                            surface: storageReferenceLabel(reference.surface, m),
                          })}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {reference.samples.join(', ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                )
              : <p className="m-0 text-sm text-foreground-secondary">{m.account_storage_usage_none()}</p>}
          <p className="m-0 text-caption text-muted-foreground">{m.account_storage_usage_canvas_note()}</p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
