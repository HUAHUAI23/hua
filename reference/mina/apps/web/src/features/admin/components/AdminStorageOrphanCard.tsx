import { useState } from 'react'
import type { StorageOrphanScanResult } from '@mina/contracts/modules/storage'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Loader2, Search } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'

import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { formatBytes } from '../../storage/domain/storage-domain'
import { useAdminStorageOrphanScan } from '../hooks/use-admin-storage'

interface AdminStorageOrphanCardProps {
  locale: MinaLocale
  m: WebMessages
  userId: string
}

/**
 * Bytes in the bucket with no row behind them. The scan reports first and
 * deletes only on a second, explicit action: the database holds nothing that
 * describes these files, so a deletion here cannot be explained afterwards.
 */
export function AdminStorageOrphanCard({ locale, m, userId }: AdminStorageOrphanCardProps) {
  const scan = useAdminStorageOrphanScan(userId)
  const [result, setResult] = useState<StorageOrphanScanResult | undefined>(undefined)
  const [isConfirmOpen, setConfirmOpen] = useState(false)

  const run = (deleteOrphans: boolean) => {
    scan.mutate(
      { deleteOrphans, minimumAgeMinutes: 60 },
      {
        onError: (error) => toast.error(getErrorMessage(error, m.admin_storage_orphans_error())),
        onSuccess: (outcome) => {
          setConfirmOpen(false)
          setResult(deleteOrphans ? undefined : outcome)
          if (deleteOrphans) {
            toast.success(m.admin_storage_orphans_deleted({
              count: formatNumber(outcome.orphanCount, locale),
              size: formatBytes(outcome.byteSize, locale),
            }))
          }
        },
      },
    )
  }

  return (
    <section className="grid gap-3 rounded-md border border-border bg-surface-container-lowest p-4">
      <header className="grid gap-1">
        <h2 className="m-0 text-sm font-semibold text-foreground">{m.admin_storage_orphans_title()}</h2>
        <p className="m-0 text-caption text-muted-foreground">{m.admin_storage_orphans_description()}</p>
      </header>

      {result
        ? (
            <p className="m-0 text-sm text-foreground">
              {result.orphanCount === 0
                ? m.admin_storage_orphans_none()
                : m.admin_storage_orphans_result({
                  count: formatNumber(result.orphanCount, locale),
                  scanned: formatNumber(result.scannedCount, locale),
                  size: formatBytes(result.byteSize, locale),
                })}
            </p>
          )
        : null}

      {result && result.samples.length > 0
        ? (
            <ul className="m-0 grid list-none gap-0.5 p-0 font-mono text-xs text-muted-foreground">
              {result.samples.map((key) => <li className="truncate" key={key}>{key}</li>)}
            </ul>
          )
        : null}

      <div className="flex items-center gap-2">
        <Button disabled={scan.isPending} onClick={() => run(false)} size="sm" type="button" variant="outline">
          {scan.isPending ? <Loader2 className="animate-spin" size={16} /> : <Search aria-hidden="true" />}
          {scan.isPending ? m.admin_storage_orphans_scanning() : m.admin_storage_orphans_scan()}
        </Button>
        {result && result.orphanCount > 0
          ? (
              <Button
                disabled={scan.isPending}
                onClick={() => setConfirmOpen(true)}
                size="sm"
                type="button"
                variant="destructive"
              >
                {m.admin_storage_orphans_delete()}
              </Button>
            )
          : null}
      </div>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !scan.isPending) setConfirmOpen(false)
        }}
        open={isConfirmOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {m.admin_storage_orphans_confirm_title({
                count: formatNumber(result?.orphanCount ?? 0, locale),
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {m.admin_storage_orphans_confirm_description({
                size: formatBytes(result?.byteSize ?? 0, locale),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={scan.isPending}>{m.storage_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={scan.isPending}
              onClick={(event) => {
                event.preventDefault()
                run(true)
              }}
              variant="destructive"
            >
              {scan.isPending ? <Loader2 className="animate-spin" size={16} /> : null}
              {m.storage_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
