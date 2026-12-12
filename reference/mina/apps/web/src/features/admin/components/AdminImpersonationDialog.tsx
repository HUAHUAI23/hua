import { useEffect, useState } from 'react'
import type { AdminImpersonationGrant, AdminUserSummary } from '@mina/contracts/modules/admin'
import { MODERATION_REASON_MAX_LENGTH } from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'
import { Check, Copy, ExternalLink, TriangleAlert } from 'lucide-react'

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

import type { WebMessages } from '../../../lib/i18n-messages'
import { impersonationLinkUrl } from '../api/admin-impersonation.client'
import { formatDateTime, userDisplayName } from '../domain/admin-user-domain'

const VALIDITY_MINUTES = [15, 60, 120] as const

interface AdminImpersonationDialogProps {
  activeLinks: readonly AdminImpersonationGrant[]
  createErrorMessage?: string | undefined
  isCreating: boolean
  isRevoking: boolean
  /** The created link, held by the panel: the token exists only in memory. */
  issued: { expiresAt: string; token: string } | undefined
  locale: MinaLocale
  m: WebMessages
  onClose(): void
  onCreate(input: { expiresInMinutes: number; reason: string }): void
  onRevoke(grantId: string): void
  user: AdminUserSummary | undefined
}

/**
 * Issues a one-time link that signs the holder in as this user. The link is a
 * credential, so the dialog treats it as one: it is shown once, it says when it
 * expires, and it warns that opening it here replaces the administrator's own
 * session — the usual mistake with a tool like this.
 */
export function AdminImpersonationDialog({
  activeLinks,
  createErrorMessage,
  isCreating,
  isRevoking,
  issued,
  locale,
  m,
  onClose,
  onCreate,
  onRevoke,
  user,
}: AdminImpersonationDialogProps) {
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState<number>(VALIDITY_MINUTES[0])

  useEffect(() => {
    setReason('')
    setMinutes(VALIDITY_MINUTES[0])
  }, [user?.id])

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={Boolean(user)}>
      <DialogContent className="max-w-lg">
        {user ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{m.admin_impersonate_dialog_title()}</DialogTitle>
              <DialogDescription>{m.admin_impersonate_dialog_description()}</DialogDescription>
            </DialogHeader>

            <p className="m-0 rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">
              {userDisplayName(user)}
            </p>

            {issued ? (
              <IssuedLink expiresAt={issued.expiresAt} locale={locale} m={m} token={issued.token} />
            ) : (
              <form
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault()
                  onCreate({ expiresInMinutes: minutes, reason: reason.trim() })
                }}
              >
                <label className="grid gap-2">
                  <span className="text-xs font-normal text-foreground-secondary">
                    {m.admin_impersonate_reason()}
                  </span>
                  <Textarea
                    className="min-h-16 rounded-md text-sm"
                    maxLength={MODERATION_REASON_MAX_LENGTH}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder={m.admin_impersonate_reason_placeholder()}
                    required
                    value={reason}
                  />
                </label>

                <div className="grid gap-2">
                  <span className="text-xs font-normal text-foreground-secondary">
                    {m.admin_impersonate_validity()}
                  </span>
                  <div className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
                    {VALIDITY_MINUTES.map((value) => (
                      <button
                        aria-pressed={value === minutes}
                        className={cn(
                          'inline-flex h-7 flex-1 items-center justify-center rounded-md px-3 text-sm transition-colors',
                          value === minutes
                            ? 'bg-background font-medium text-foreground'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                        key={value}
                        onClick={() => setMinutes(value)}
                        type="button"
                      >
                        {validityLabel(value, m)}
                      </button>
                    ))}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {m.admin_impersonate_session_note()}
                  </span>
                </div>

                {createErrorMessage ? (
                  <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
                    {createErrorMessage}
                  </p>
                ) : null}

                <DialogFooter>
                  <Button onClick={onClose} type="button" variant="outline">
                    {m.admin_dialog_cancel()}
                  </Button>
                  <Button disabled={isCreating || !reason.trim()} type="submit">
                    {m.admin_impersonate_submit()}
                  </Button>
                </DialogFooter>
              </form>
            )}

            {activeLinks.length > 0 ? (
              <section className="grid gap-2 border-t border-border pt-3">
                <h3 className="m-0 text-xs font-medium text-muted-foreground">
                  {m.admin_impersonate_active_title()}
                </h3>
                <ul className="m-0 grid list-none gap-0.5 p-0">
                  {activeLinks.map((link) => (
                    <li
                      className="flex min-h-8 items-center gap-3 rounded-md px-2 text-sm hover:bg-accent"
                      key={link.id}
                    >
                      <span className="min-w-0 flex-1 truncate text-foreground-secondary">
                        {link.reason}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {m.admin_impersonate_active_expires({
                          expiry: formatDateTime(link.expiresAt, locale) ?? link.expiresAt,
                        })}
                      </span>
                      <Button
                        disabled={isRevoking}
                        onClick={() => onRevoke(link.id)}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        {m.admin_impersonate_revoke()}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {issued ? (
              <DialogFooter>
                <Button onClick={onClose} type="button">
                  {m.admin_impersonate_done()}
                </Button>
              </DialogFooter>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function IssuedLink({
  expiresAt,
  locale,
  m,
  token,
}: {
  expiresAt: string
  locale: MinaLocale
  m: WebMessages
  token: string
}) {
  const [copied, setCopied] = useState(false)
  const url = impersonationLinkUrl(token)

  useEffect(() => {
    if (!copied) {
      return undefined
    }
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      // A blocked clipboard is not a failure worth a dialog: the full URL is
      // already on screen and selectable.
      setCopied(false)
    }
  }

  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <p className="m-0 text-sm font-medium text-foreground">{m.admin_impersonate_ready_title()}</p>
        <p className="m-0 text-sm leading-6 text-muted-foreground">
          {m.admin_impersonate_ready_description({
            expiry: formatDateTime(expiresAt, locale) ?? expiresAt,
          })}
        </p>
      </div>

      <code className="block overflow-x-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs break-all text-foreground-secondary">
        {url}
      </code>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void copy()} type="button">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? m.admin_impersonate_copied() : m.admin_impersonate_copy()}
        </Button>
        <Button asChild type="button" variant="outline">
          <a href={url} rel="noreferrer noopener" target="_blank">
            <ExternalLink aria-hidden="true" />
            {m.admin_impersonate_open()}
          </a>
        </Button>
      </div>

      <p className="m-0 flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        {m.admin_impersonate_shown_once()}
      </p>
    </div>
  )
}

const validityLabel = (minutes: number, m: WebMessages): string => {
  switch (minutes) {
    case 60:
      return m.admin_impersonate_validity_60m()
    case 120:
      return m.admin_impersonate_validity_120m()
    default:
      return m.admin_impersonate_validity_15m()
  }
}
