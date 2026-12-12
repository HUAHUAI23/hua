import { useState } from 'react'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Loader2, Trash2 } from 'lucide-react'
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
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { StorageRetentionPolicyEditor } from './StorageRetentionPolicyEditor'

import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { formatBytes } from '../../storage/domain/storage-domain'
import { formatDateTime } from '../domain/admin-user-domain'
import {
  useStorageCleanupMutation,
  useStorageCleanupPreview,
  useStorageCleanupRuns,
  useStorageRetentionPolicy,
  useStorageRetentionPolicyMutation,
} from '../hooks/use-admin-storage'

interface AdminStorageCleanupPanelProps {
  locale: MinaLocale
  m: WebMessages
  /** Set when an account is selected on the other tab, to offer a scoped run. */
  scopedUserId?: string | undefined
}

/**
 * The platform side of deletion: how long files are kept after their owner can
 * no longer recover them, and the sweep that takes the bytes out of the bucket.
 * Nothing here can shorten a restore window someone was already promised — a
 * cleanup only reclaims what the policy already considers reclaimable.
 */
export function AdminStorageCleanupPanel({ locale, m, scopedUserId }: AdminStorageCleanupPanelProps) {
  const policyQuery = useStorageRetentionPolicy()
  const policyMutation = useStorageRetentionPolicyMutation()
  const [scopeToAccount, setScopeToAccount] = useState(false)
  const previewUserId = scopeToAccount ? scopedUserId : undefined
  const previewQuery = useStorageCleanupPreview(previewUserId)
  const runsQuery = useStorageCleanupRuns({ limit: 10, offset: 0 })
  const cleanupMutation = useStorageCleanupMutation()
  const [isConfirmOpen, setConfirmOpen] = useState(false)

  const runCleanup = () => {
    cleanupMutation.mutate(
      previewUserId ? { userId: previewUserId } : {},
      {
        onError: (error) => toast.error(getErrorMessage(error, m.admin_storage_cleanup_error())),
        onSuccess: (run) => {
          setConfirmOpen(false)
          toast.success(m.admin_storage_cleanup_started({
            count: formatNumber(run.objectCount, locale),
            size: formatBytes(run.byteSize, locale),
          }))
        },
      },
    )
  }

  const preview = previewQuery.data

  return (
    <div className="grid w-full min-w-0 max-w-4xl gap-8">
      {policyQuery.isError && !policyQuery.data
        ? <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="status">
            {m.admin_storage_policy_load_error()}
            <Button onClick={() => { void policyQuery.refetch() }} size="sm" variant="outline">{m.admin_retention_retry()}</Button>
          </div>
        : policyQuery.data
          ? <StorageRetentionPolicyEditor locale={locale} m={m} pending={policyMutation.isPending} view={policyQuery.data}
              onSave={(policy, expectedRevision, saved) => policyMutation.mutate({ ...policy, expectedRevision }, {
                onError: error => toast.error(getErrorMessage(error, m.admin_storage_policy_error())),
                onSuccess: view => { saved(view); toast.success(m.admin_storage_policy_saved()) },
              })} />
          : <Skeleton className="h-40 w-full rounded-md" />}

      <section className="grid gap-3 border-t border-border pt-6">
        <h2 className="m-0 text-sm font-semibold text-foreground">{m.admin_storage_cleanup_title()}</h2>

        {previewQuery.isError
          ? <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="status">
              <span>{m.admin_storage_preview_load_error()}</span>
              <Button onClick={() => { void previewQuery.refetch() }} size="sm" variant="outline">{m.admin_retention_retry()}</Button>
            </div>
          : !preview
          ? <Skeleton className="h-24 w-full rounded-md" />
          : (
              <div className="grid gap-1.5 text-sm">
                <p className={cn('m-0', preview.eligibleObjectCount > 0 ? 'text-foreground' : 'text-foreground-secondary')}>
                  {preview.eligibleObjectCount > 0
                    ? m.admin_storage_cleanup_eligible({
                      count: formatNumber(preview.eligibleObjectCount, locale),
                      size: formatBytes(preview.eligibleBytes, locale),
                    })
                    : m.admin_storage_cleanup_nothing()}
                </p>
                <p className="m-0 text-caption text-muted-foreground">
                  {m.admin_storage_cleanup_waiting({
                    count: formatNumber(preview.pendingPurgeObjectCount, locale),
                    size: formatBytes(preview.pendingPurgeBytes, locale),
                  })}
                </p>
                <p className="m-0 text-caption text-muted-foreground">
                  {m.admin_storage_cleanup_in_bin({
                    count: formatNumber(preview.trashedObjectCount, locale),
                    size: formatBytes(preview.trashedBytes, locale),
                  })}
                </p>
                {preview.nextEligibleAt
                  ? (
                      <p className="m-0 text-caption text-muted-foreground">
                        {m.admin_storage_cleanup_next({
                          date: formatDateTime(preview.nextEligibleAt, locale) ?? preview.nextEligibleAt,
                        })}
                      </p>
                    )
                  : null}
              </div>
            )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {scopedUserId
            ? (
                <label className="flex items-center gap-2 text-sm text-foreground-secondary" htmlFor="storage-cleanup-scope">
                  <Switch
                    checked={scopeToAccount}
                    id="storage-cleanup-scope"
                    onCheckedChange={setScopeToAccount}
                  />
                  {m.admin_storage_cleanup_scope_account()}
                </label>
              )
            : <span />}
          <Button
            disabled={cleanupMutation.isPending || previewQuery.isError || !preview || preview.eligibleObjectCount === 0}
            onClick={() => setConfirmOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {cleanupMutation.isPending ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <Trash2 aria-hidden="true" />}
            {cleanupMutation.isPending ? m.admin_storage_cleanup_running() : m.admin_storage_cleanup_run()}
          </Button>
        </div>
      </section>

      <section className="grid gap-3 border-t border-border pt-6">
        <h2 className="m-0 text-sm font-semibold text-foreground">{m.admin_storage_runs_title()}</h2>
        {runsQuery.isError
          ? <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="status">
              <span>{m.admin_storage_runs_load_error()}</span>
              <Button onClick={() => { void runsQuery.refetch() }} size="sm" variant="outline">{m.admin_retention_retry()}</Button>
            </div>
          : runsQuery.isLoading
            ? <Skeleton className="h-16 w-full rounded-md" />
            : runsQuery.data && runsQuery.data.items.length > 0
          ? (
              <ul className="m-0 grid list-none divide-y divide-border p-0">
                {runsQuery.data.items.map((run) => (
                  <li
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-xs"
                    key={run.id}
                  >
                    <span className="text-foreground">{formatDateTime(run.startedAt, locale) ?? run.startedAt}</span>
                    <span className="text-foreground-secondary">
                      {run.trigger === 'manual' ? m.admin_storage_run_trigger_manual() : m.admin_storage_run_trigger_scheduled()}
                    </span>
                    <span className="text-foreground-secondary">
                      {run.scope === 'account' ? m.admin_storage_run_scope_account() : m.admin_storage_run_scope_platform()}
                    </span>
                    <span className="tabular-nums text-foreground-secondary">
                      {formatNumber(run.objectCount, locale)} · {formatBytes(run.byteSize, locale)}
                    </span>
                    <span className="flex-1" />
                    <Badge
                      className={cn(
                        'rounded-md',
                        run.status === 'failed'
                          ? 'border-destructive/30 bg-destructive/10 text-destructive'
                          : run.status === 'partial'
                            ? 'border-warning/30 bg-warning/10 text-warning'
                            : 'border-border bg-surface-container-highest text-foreground-secondary',
                      )}
                      variant="outline"
                    >
                      {runStatusLabel(run.status, m)}
                    </Badge>
                  </li>
                ))}
              </ul>
            )
          : <p className="m-0 text-sm text-muted-foreground">{m.admin_storage_runs_empty()}</p>}
      </section>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !cleanupMutation.isPending) setConfirmOpen(false)
        }}
        open={isConfirmOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {m.admin_storage_cleanup_confirm_title({
                count: formatNumber(preview?.eligibleObjectCount ?? 0, locale),
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {m.admin_storage_cleanup_confirm_description({
                size: formatBytes(preview?.eligibleBytes ?? 0, locale),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cleanupMutation.isPending}>{m.storage_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={cleanupMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                runCleanup()
              }}
              variant="destructive"
            >
              {cleanupMutation.isPending ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : null}
              {m.storage_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

const runStatusLabel = (status: string, m: WebMessages): string => {
  switch (status) {
    case 'running':
      return m.admin_storage_run_status_running()
    case 'partial':
      return m.admin_storage_run_status_partial()
    case 'failed':
      return m.admin_storage_run_status_failed()
    default:
      return m.admin_storage_run_status_succeeded()
  }
}
