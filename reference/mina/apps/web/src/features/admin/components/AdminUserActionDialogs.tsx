import { useEffect, useState } from 'react'
import type { RiskStatus, UserRole, UserStatus } from '@mina/contracts/modules/accounts'
import { CREDIT_AMOUNT_MAX, CREDIT_DECIMAL_PLACES, creditDecimalPlaces } from '@mina/contracts/modules/billing'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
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
import { Input } from '@mina/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import {
  formatCredit,
  riskLabel,
  riskStatuses,
  roleLabel,
  statusLabel,
  userDisplayName,
  userRoles,
  userStatuses,
} from '../domain/admin-user-domain'
import type { AdminUserAction } from './AdminUsersTable'

const dialogActions = ['credits', 'risk', 'role', 'status'] as const

interface AdminUserActionDialogProps {
  action: AdminUserAction | undefined
  errorMessage?: string | undefined
  isPending: boolean
  locale: MinaLocale
  m: WebMessages
  onClose(): void
  onSubmitCredits(input: { amount: number; reason: string }): void
  onSubmitRisk(input: { reason?: string; riskStatus: RiskStatus }): void
  onSubmitRole(input: { role: UserRole }): void
  onSubmitStatus(input: { reason?: string; status: UserStatus }): void
  user: AdminUserSummary | undefined
}

export function AdminUserActionDialog({
  action,
  errorMessage,
  isPending,
  locale,
  m,
  onClose,
  onSubmitCredits,
  onSubmitRisk,
  onSubmitRole,
  onSubmitStatus,
  user,
}: AdminUserActionDialogProps) {
  // The blacklist actions have their own dialogs; without this the shared one
  // would open an empty surface for them.
  const open = Boolean(user) && dialogActions.includes(action as (typeof dialogActions)[number])

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogContent className="max-w-md">
        {action === 'credits' && user ? (
          <CreditForm
            errorMessage={errorMessage}
            isPending={isPending}
            locale={locale}
            m={m}
            onClose={onClose}
            onSubmit={onSubmitCredits}
            user={user}
          />
        ) : null}
        {action === 'risk' && user ? (
          <ChoiceForm
            description={m.admin_risk_dialog_description()}
            errorMessage={errorMessage}
            initialValue={user.riskStatus}
            isPending={isPending}
            m={m}
            onClose={onClose}
            onSubmit={(value, reason) => onSubmitRisk({ ...(reason ? { reason } : {}), riskStatus: value as RiskStatus })}
            options={riskStatuses.map((value) => ({ label: riskLabel(value, m), value }))}
            submitLabel={m.admin_risk_dialog_submit()}
            title={m.admin_risk_dialog_title()}
            userName={userDisplayName(user)}
            withReason
          />
        ) : null}
        {action === 'status' && user ? (
          <ChoiceForm
            description={m.admin_status_dialog_description()}
            errorMessage={errorMessage}
            initialValue={user.status}
            isPending={isPending}
            m={m}
            onClose={onClose}
            onSubmit={(value, reason) => onSubmitStatus({ ...(reason ? { reason } : {}), status: value as UserStatus })}
            options={userStatuses.map((value) => ({ label: statusLabel(value, m), value }))}
            submitLabel={m.admin_status_dialog_submit()}
            title={m.admin_status_dialog_title()}
            userName={userDisplayName(user)}
            withReason
          />
        ) : null}
        {action === 'role' && user ? (
          <ChoiceForm
            description={m.admin_role_dialog_description()}
            errorMessage={errorMessage}
            initialValue={user.role}
            isPending={isPending}
            m={m}
            onClose={onClose}
            onSubmit={(value) => onSubmitRole({ role: value as UserRole })}
            options={userRoles.map((value) => ({ label: roleLabel(value, m), value }))}
            submitLabel={m.admin_role_dialog_submit()}
            title={m.admin_role_dialog_title()}
            userName={userDisplayName(user)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function CreditForm({
  errorMessage,
  isPending,
  locale,
  m,
  onClose,
  onSubmit,
  user,
}: {
  errorMessage?: string | undefined
  isPending: boolean
  locale: MinaLocale
  m: WebMessages
  onClose(): void
  onSubmit(input: { amount: number; reason: string }): void
  user: AdminUserSummary
}) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [localError, setLocalError] = useState<string | undefined>(undefined)

  useEffect(() => {
    setAmount('')
    setReason('')
    setLocalError(undefined)
  }, [user.id])

  // The same bounds the ledger enforces, checked before the request so an
  // impossible figure is a field error under the input rather than a rejected
  // adjustment after a round trip.
  const parsed = Number(amount.trim())
  const hasAmount = amount.trim().length > 0 && Number.isFinite(parsed)
  const nextBalance = hasAmount ? user.accountCreditBalance + parsed : undefined
  const amountError = !hasAmount || parsed === 0
    ? undefined
    : Math.abs(parsed) > CREDIT_AMOUNT_MAX || (nextBalance ?? 0) > CREDIT_AMOUNT_MAX
      ? m.admin_credit_dialog_amount_too_large({ limit: formatCredit(CREDIT_AMOUNT_MAX, locale) })
      : creditDecimalPlaces(parsed) > CREDIT_DECIMAL_PLACES
        ? m.admin_credit_dialog_amount_precision()
        : (nextBalance ?? 0) < 0
          ? m.admin_credit_dialog_result_negative()
          : undefined

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!hasAmount || parsed === 0) {
      setLocalError(m.admin_credit_dialog_amount_invalid())
      return
    }
    if (amountError) {
      setLocalError(amountError)
      return
    }
    setLocalError(undefined)
    onSubmit({ amount: parsed, reason: reason.trim() })
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{m.admin_credit_dialog_title()}</DialogTitle>
        <DialogDescription>{m.admin_credit_dialog_description()}</DialogDescription>
      </DialogHeader>

      <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2">
        <span className="text-caption text-foreground-secondary">{userDisplayName(user)}</span>
        <span className="text-caption tabular-nums text-foreground">
          {m.admin_credit_dialog_current()}: {formatCredit(user.accountCreditBalance, locale)}
        </span>
      </div>

      <label className="grid gap-2">
        <span className="text-xs font-normal text-foreground-secondary">{m.admin_credit_dialog_amount()}</span>
        <Input
          aria-invalid={Boolean(amountError) || undefined}
          autoFocus
          className="h-9 rounded-md text-sm tabular-nums"
          inputMode="decimal"
          // Long enough for the largest amount the ledger holds, and no longer:
          // a field that accepts 40 digits only fails later, at the database.
          maxLength={20}
          onChange={(event) => setAmount(event.target.value)}
          placeholder={m.admin_credit_dialog_amount_placeholder()}
          value={amount}
        />
        {/* Fixed height, so typing does not shift the dialog under the caret. */}
        <span className={cn(
          'min-h-4 text-xs',
          amountError ? 'text-destructive' : 'text-muted-foreground',
        )}>
          {amountError ?? (nextBalance === undefined
            ? ''
            : m.admin_credit_dialog_result({ balance: formatCredit(nextBalance, locale) }))}
        </span>
      </label>

      <label className="grid gap-2">
        <span className="text-xs font-normal text-foreground-secondary">{m.admin_credit_dialog_reason()}</span>
        <Textarea
          className="min-h-16 rounded-md text-sm"
          maxLength={MODERATION_REASON_MAX_LENGTH}
          onChange={(event) => setReason(event.target.value)}
          placeholder={m.admin_credit_dialog_reason_placeholder()}
          required
          value={reason}
        />
      </label>

      <FormError message={localError ?? errorMessage} />

      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          {m.admin_dialog_cancel()}
        </Button>
        <Button disabled={isPending || !reason.trim() || Boolean(amountError)} type="submit">
          {m.admin_credit_dialog_submit()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function ChoiceForm({
  description,
  errorMessage,
  initialValue,
  isPending,
  m,
  onClose,
  onSubmit,
  options,
  submitLabel,
  title,
  userName,
  withReason = false,
}: {
  description: string
  errorMessage?: string | undefined
  initialValue: string
  isPending: boolean
  m: WebMessages
  onClose(): void
  onSubmit(value: string, reason: string): void
  options: Array<{ label: string; value: string }>
  submitLabel: string
  title: string
  userName: string
  withReason?: boolean
}) {
  const [value, setValue] = useState(initialValue)
  const [reason, setReason] = useState('')

  useEffect(() => {
    setValue(initialValue)
    setReason('')
  }, [initialValue])

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(value, reason.trim())
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      <div className="rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">{userName}</div>

      <Select onValueChange={setValue} value={value}>
        <SelectTrigger className="h-9 w-full rounded-md text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
          {options.map((option) => (
            <SelectItem className="h-9 px-3 text-sm focus:bg-accent" key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {withReason ? (
        <label className="grid gap-2">
          <span className="text-xs font-normal text-foreground-secondary">{m.admin_dialog_reason()}</span>
          <Textarea
            className="min-h-16 rounded-md text-sm"
            maxLength={MODERATION_REASON_MAX_LENGTH}
            onChange={(event) => setReason(event.target.value)}
            placeholder={m.admin_dialog_reason_placeholder()}
            value={reason}
          />
        </label>
      ) : null}

      <FormError message={errorMessage} />

      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          {m.admin_dialog_cancel()}
        </Button>
        <Button disabled={isPending || value === initialValue} type="submit">
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}

function FormError({ message }: { message: string | undefined }) {
  if (!message) {
    return null
  }
  return (
    <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
      {message}
    </p>
  )
}
