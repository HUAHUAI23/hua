import { useEffect, useState } from 'react'
import type {
  AdminUserSummary,
  BlockAdminUserInput,
  UnblockAdminUserInput,
} from '@mina/contracts/modules/admin'
import { MODERATION_REASON_MAX_LENGTH } from '@mina/contracts/modules/admin'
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
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { NumberStepper } from '../../../components/form/NumberStepper'
import type { WebMessages } from '../../../lib/i18n-messages'
import { blockDurationLabel, blockDurations } from '../domain/admin-blacklist-domain'
import { formatDateTime, userDisplayName } from '../domain/admin-user-domain'

const PERMANENT = 'permanent'
const CUSTOM = 'custom'

interface AdminUserBlockDialogProps {
  errorMessage?: string | undefined
  isPending: boolean
  locale: MinaLocale
  m: WebMessages
  onClose(): void
  onSubmit(input: BlockAdminUserInput): void
  user: AdminUserSummary | undefined
}

/**
 * Adding an account to the blacklist. The duration is a choice between real
 * presets, not a free number the operator has to convert into hours, and the
 * form says the exact instant the ban lifts before it is applied.
 */
export function AdminUserBlockDialog({
  errorMessage,
  isPending,
  locale,
  m,
  onClose,
  onSubmit,
  user,
}: AdminUserBlockDialogProps) {
  const [choice, setChoice] = useState<string>(String(blockDurations[0]))
  const [customHours, setCustomHours] = useState(48)
  const [reason, setReason] = useState('')

  useEffect(() => {
    setChoice(String(blockDurations[0]))
    setCustomHours(48)
    setReason('')
  }, [user?.id])

  const durationHours = choice === PERMANENT
    ? null
    : choice === CUSTOM
      ? customHours
      : Number(choice)

  const until = durationHours === null
    ? undefined
    : new Date(Date.now() + durationHours * 3_600_000).toISOString()

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={Boolean(user)}>
      <DialogContent className="max-w-md">
        {user ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              onSubmit({ durationHours, reason: reason.trim() })
            }}
          >
            <DialogHeader>
              <DialogTitle>{m.admin_block_dialog_title()}</DialogTitle>
              <DialogDescription>{m.admin_block_dialog_description()}</DialogDescription>
            </DialogHeader>

            <p className="m-0 rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">
              {userDisplayName(user)}
            </p>

            <div className="grid gap-2">
              <span className="text-xs font-normal text-foreground-secondary">
                {m.admin_block_dialog_duration()}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {blockDurations.map((hours) => (
                  <DurationChip
                    active={choice === String(hours)}
                    key={hours}
                    label={blockDurationLabel(hours, m)}
                    onSelect={() => setChoice(String(hours))}
                  />
                ))}
                <DurationChip
                  active={choice === CUSTOM}
                  label={m.admin_block_duration_custom()}
                  onSelect={() => setChoice(CUSTOM)}
                />
                <DurationChip
                  active={choice === PERMANENT}
                  danger
                  label={m.admin_block_duration_permanent()}
                  onSelect={() => setChoice(PERMANENT)}
                />
              </div>
              {choice === CUSTOM ? (
                <div className="flex items-center gap-2">
                  <NumberStepper
                    ariaLabel={m.admin_block_duration_custom()}
                    className="w-40"
                    largeStep={24}
                    max={87_600}
                    min={1}
                    onChange={(value) => setCustomHours(value ?? 1)}
                    value={customHours}
                  />
                  <span className="text-xs text-muted-foreground">
                    {m.admin_block_duration_custom_unit()}
                  </span>
                </div>
              ) : null}
              {/* The consequence, in a fixed-height line so the dialog never jumps. */}
              <p className="m-0 min-h-5 text-xs text-muted-foreground">
                {until
                  ? m.admin_block_dialog_until({ date: formatDateTime(until, locale) ?? until })
                  : m.admin_block_dialog_permanent_hint()}
              </p>
            </div>

            <label className="grid gap-2">
              <span className="text-xs font-normal text-foreground-secondary">
                {m.admin_block_dialog_reason()}
              </span>
              <Textarea
                className="min-h-16 rounded-md text-sm"
                maxLength={MODERATION_REASON_MAX_LENGTH}
                onChange={(event) => setReason(event.target.value)}
                placeholder={m.admin_block_dialog_reason_placeholder()}
                required
                value={reason}
              />
            </label>

            {errorMessage ? (
              <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
                {errorMessage}
              </p>
            ) : null}

            <DialogFooter>
              <Button onClick={onClose} type="button" variant="outline">
                {m.admin_dialog_cancel()}
              </Button>
              <Button disabled={isPending || !reason.trim()} type="submit" variant="destructive">
                {m.admin_block_dialog_submit()}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

interface AdminUserUnblockDialogProps {
  errorMessage?: string | undefined
  isPending: boolean
  m: WebMessages
  onClose(): void
  onSubmit(input: UnblockAdminUserInput): void
  user: AdminUserSummary | undefined
}

export function AdminUserUnblockDialog({
  errorMessage,
  isPending,
  m,
  onClose,
  onSubmit,
  user,
}: AdminUserUnblockDialogProps) {
  const [reason, setReason] = useState('')

  useEffect(() => {
    setReason('')
  }, [user?.id])

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={Boolean(user)}>
      <DialogContent className="max-w-md">
        {user ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              onSubmit(reason.trim() ? { reason: reason.trim() } : {})
            }}
          >
            <DialogHeader>
              <DialogTitle>{m.admin_unblock_dialog_title()}</DialogTitle>
              <DialogDescription>{m.admin_unblock_dialog_description()}</DialogDescription>
            </DialogHeader>

            <div className="grid gap-1 rounded-md bg-muted px-3 py-2">
              <span className="text-caption text-foreground-secondary">{userDisplayName(user)}</span>
              <span className="text-xs text-muted-foreground">
                {user.blockedReason ?? m.admin_blacklist_no_reason()}
              </span>
            </div>

            <label className="grid gap-2">
              <span className="text-xs font-normal text-foreground-secondary">
                {m.admin_dialog_reason()}
              </span>
              <Textarea
                className="min-h-16 rounded-md text-sm"
                maxLength={MODERATION_REASON_MAX_LENGTH}
                onChange={(event) => setReason(event.target.value)}
                placeholder={m.admin_dialog_reason_placeholder()}
                value={reason}
              />
            </label>

            {errorMessage ? (
              <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
                {errorMessage}
              </p>
            ) : null}

            <DialogFooter>
              <Button onClick={onClose} type="button" variant="outline">
                {m.admin_dialog_cancel()}
              </Button>
              <Button disabled={isPending} type="submit">
                {m.admin_unblock_dialog_submit()}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function DurationChip({
  active,
  danger,
  label,
  onSelect,
}: {
  active: boolean
  danger?: boolean
  label: string
  onSelect(): void
}) {
  return (
    <button
      aria-pressed={active}
      className={cn(
        'inline-flex h-8 items-center rounded-md border px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
        active
          ? danger
            ? 'border-destructive/30 bg-destructive/10 font-medium text-destructive'
            : 'border-border bg-accent font-medium text-foreground'
          : 'border-border bg-background text-foreground-secondary hover:bg-accent hover:text-foreground',
      )}
      onClick={onSelect}
      type="button"
    >
      {label}
    </button>
  )
}
