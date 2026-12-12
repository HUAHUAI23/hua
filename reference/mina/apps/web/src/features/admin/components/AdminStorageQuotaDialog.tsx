import { useEffect, useState } from 'react'
import type { AdminUserStorageOverview } from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'

import type { WebMessages } from '../../../lib/i18n-messages'
import {
  bytesFromGigabytes,
  formatBytes,
  gigabytes,
} from '../../storage/domain/storage-domain'

interface AdminStorageQuotaDialogProps {
  errorMessage?: string | undefined
  isPending: boolean
  locale: MinaLocale
  m: WebMessages
  onClose(): void
  onSubmit(input: { quotaBytes: number | null; reason?: string }): void
  open: boolean
  overview: AdminUserStorageOverview | undefined
}

/**
 * Edits the account's ceiling in gigabytes, because that is the unit the plan
 * is discussed in; the contract stays in bytes. Clearing the override is its
 * own action rather than "type the default number", so an account put back on
 * the platform default keeps tracking that default when it moves.
 */
export function AdminStorageQuotaDialog({
  errorMessage,
  isPending,
  locale,
  m,
  onClose,
  onSubmit,
  open,
  overview,
}: AdminStorageQuotaDialogProps) {
  const [quota, setQuota] = useState('')
  const [reason, setReason] = useState('')
  const [localError, setLocalError] = useState<string | undefined>(undefined)

  useEffect(() => {
    setQuota(overview ? String(gigabytes(overview.quotaBytes)) : '')
    setReason('')
    setLocalError(undefined)
  }, [open, overview])

  if (!overview) {
    return null
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsed = Number(quota)
    if (!Number.isFinite(parsed) || parsed < 0) {
      setLocalError(m.storage_quota_invalid())
      return
    }
    setLocalError(undefined)
    onSubmit({
      quotaBytes: bytesFromGigabytes(parsed),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogContent className="max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{m.storage_quota_dialog_title()}</DialogTitle>
            <DialogDescription>{m.storage_quota_dialog_description()}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2">
            <span className="text-caption text-foreground-secondary">
              {m.storage_quota_current_usage()}
            </span>
            <span className="font-mono text-caption tabular-nums text-foreground">
              {formatBytes(overview.usedBytes, locale)}
            </span>
          </div>

          <label className="grid gap-2">
            <span className="text-xs font-normal text-foreground-secondary">
              {m.storage_quota_field()}
            </span>
            <Input
              autoFocus
              className="h-9 rounded-md text-sm tabular-nums"
              inputMode="decimal"
              min={0}
              onChange={(event) => setQuota(event.target.value)}
              placeholder={m.storage_quota_field_placeholder()}
              step="0.5"
              type="number"
              value={quota}
            />
          </label>

          <label className="grid gap-2">
            <span className="text-xs font-normal text-foreground-secondary">
              {m.storage_quota_reason()}
            </span>
            <Textarea
              className="min-h-16 rounded-md text-sm"
              onChange={(event) => setReason(event.target.value)}
              placeholder={m.storage_quota_reason_placeholder()}
              value={reason}
            />
          </label>

          {localError || errorMessage ? (
            <p className="m-0 text-sm text-destructive">{localError ?? errorMessage}</p>
          ) : null}

          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              className="sm:mr-auto"
              disabled={isPending || overview.quotaSource !== 'account'}
              onClick={() => onSubmit({
                quotaBytes: null,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              })}
              type="button"
              variant="ghost"
            >
              {m.storage_quota_use_default({
                size: formatBytes(overview.defaultQuotaBytes, locale),
              })}
            </Button>
            <div className="flex gap-2">
              <Button disabled={isPending} onClick={onClose} type="button" variant="outline">
                {m.storage_quota_cancel()}
              </Button>
              <Button disabled={isPending} type="submit">
                {m.storage_quota_submit()}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
