import { useState } from 'react'
import { Loader2 } from 'lucide-react'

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
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'

import type { WebMessages } from '../../../lib/i18n-messages'

export type AdminStorageAction = 'delete' | 'expire' | 'restore'

interface AdminStorageObjectActionDialogProps {
  action: AdminStorageAction | undefined
  count: number
  errorMessage?: string | undefined
  isPending: boolean
  m: WebMessages
  onCancel(): void
  onConfirm(reason: string): void
}

const actionLabel = (action: AdminStorageAction, m: WebMessages): string => {
  if (action === 'expire') return m.admin_storage_object_expire()
  if (action === 'restore') return m.admin_storage_object_restore()
  return m.admin_storage_object_delete()
}

/**
 * An operator acting on files they do not own states why. The reason is written
 * to that account's own moderation history, so the person it was done to can be
 * told what happened and by whom.
 */
export function AdminStorageObjectActionDialog({
  action,
  count,
  errorMessage,
  isPending,
  m,
  onCancel,
  onConfirm,
}: AdminStorageObjectActionDialogProps) {
  const [reason, setReason] = useState('')

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open && !isPending) {
          setReason('')
          onCancel()
        }
      }}
      open={Boolean(action)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {m.admin_storage_object_action_title({
              action: action ? actionLabel(action, m) : '',
              count,
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {action === 'expire'
              ? m.admin_storage_object_action_expire_description()
              : m.admin_storage_object_action_description()}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="grid gap-1.5">
          <Label htmlFor="admin-storage-action-reason">{m.admin_storage_object_action_reason()}</Label>
          <Textarea
            id="admin-storage-action-reason"
            onChange={(event) => setReason(event.target.value)}
            placeholder={m.admin_storage_object_action_reason_placeholder()}
            rows={2}
            value={reason}
          />
        </div>

        {errorMessage ? <p className="m-0 text-sm text-destructive" role="alert">{errorMessage}</p> : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{m.storage_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={(event) => {
              event.preventDefault()
              onConfirm(reason.trim())
            }}
            variant={action === 'restore' ? 'default' : 'destructive'}
          >
            {isPending ? <Loader2 className="animate-spin" size={16} /> : null}
            {m.storage_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
