import { AdminUserMoguInvite } from './AdminUserMoguInvite'
import { AdminUserAuthPanel } from './AdminAuthLimits'
import type { AdminUserDetail, AdminUserSummary } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import { Badge } from '@mina/ui/components/badge'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { useAdminUserStorageOverview } from '../hooks/use-admin-storage'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { DetailFacts, DetailHistoryRow, DetailIdentifier, DetailSection, DetailStats } from './AdminDetailSheet'
import { useAdminUserMutations } from '../hooks/use-admin-users'
import { formatBytes, usageToneClassName } from '../../storage/domain/storage-domain'
import {
  authEventLabel,
  formatCredit,
  formatDateTime,
  formatPlace,
  riskLabel,
  riskToneClassName,
  roleLabel,
  roleToneClassName,
  statusLabel,
  statusToneClassName,
  userDisplayName,
} from '../domain/admin-user-domain'

interface AdminUserDetailSheetProps {
  detail: AdminUserDetail | undefined
  errorMessage?: string | undefined
  isLoading: boolean
  locale: MinaLocale
  m: WebMessages
  onOpenBilling(userId: string): void
  onOpenChange(open: boolean): void
  onOpenStorage(userId: string): void
  user: AdminUserSummary | undefined
}

export function AdminUserDetailSheet({
  detail,
  errorMessage,
  isLoading,
  locale,
  m,
  onOpenBilling,
  onOpenChange,
  onOpenStorage,
  user,
}: AdminUserDetailSheetProps) {
  const storageQuery = useAdminUserStorageOverview(user?.id)
  const growthEnabled = usePublicAiPlatformSettings().data?.growthEnabled === true
  // The row the operator clicked renders the header immediately; the detail
  // request only fills in the history below it.
  const summary = detail?.user ?? user
  const storage = storageQuery.data
  const storagePercent = storage && storage.quotaBytes > 0 ? Math.min((storage.usedBytes / storage.quotaBytes) * 100, 100) : 0
  const name = summary ? userDisplayName(summary) : m.admin_user_detail_title()
  const place = summary ? formatPlace({
    ...(summary.registeredCity ? { city: summary.registeredCity } : {}),
    ...(summary.registeredCountry ? { country: summary.registeredCountry } : {}),
    ...(summary.registeredRegion ? { region: summary.registeredRegion } : {}),
  }) : undefined

  return (
    <Sheet onOpenChange={onOpenChange} open={Boolean(user)}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-lg" side="right">
        <SheetHeader className="gap-2.5 border-b border-border px-5 pt-5 pb-4">
          <div className="flex min-w-0 items-center gap-3 pr-6">
            <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full text-caption font-medium text-white"
              style={{ backgroundColor: presenceColorForKey(summary?.id ?? 'user') }}>{name.slice(0, 2).toUpperCase()}</span>
            <div className="grid min-w-0 gap-0.5">
              <SheetTitle className="truncate text-base">{name}</SheetTitle>
              <SheetDescription className="truncate text-xs text-muted-foreground">{summary?.email ?? summary?.phone ?? m.admin_user_detail_title()}</SheetDescription>
            </div>
          </div>
          {summary ? <UserFlags m={m} user={summary} /> : null}
        </SheetHeader>

        {summary ? <DetailStats items={[
          { label: m.admin_user_detail_credit(), value: formatCredit(summary.accountCreditBalance, locale),
            action: { label: m.admin_user_detail_billing_open(), onClick: () => onOpenBilling(summary.id) } },
          ...(growthEnabled ? [{ label: m.growth_member_column(), value: summary.membershipTierName ?? m.growth_member_default_short() }] : []),
          { label: m.admin_user_detail_storage(), value: storage ? <span className="grid gap-1.5">
            <span title={`${formatBytes(storage.usedBytes, locale)} / ${formatBytes(storage.quotaBytes, locale)}`}>{formatNumber(Math.round(storagePercent), locale)}%</span>
            <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-surface-container-highest"><span className={cn('block h-full rounded-full', storagePercent >= 80 ? usageToneClassName(storagePercent) : 'bg-foreground-quaternary')} style={{ width: `${storagePercent}%` }} /></span>
          </span> : '—', tone: storagePercent >= 100 ? 'destructive' : undefined,
            action: { label: m.admin_user_detail_storage_open(), onClick: () => onOpenStorage(summary.id) } },
        ]} /> : null}

        {errorMessage ? <p className="m-5 mb-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">{errorMessage}</p> : null}

        <div className="grid divide-y divide-border">
          {summary ? <DetailSection title={m.admin_user_detail_registration()}>
            <DetailFacts items={[
              { label: m.admin_user_detail_created(), value: formatDateTime(summary.createdAt, locale) },
              { label: m.admin_users_table_last_seen(), value: formatDateTime(summary.lastLoginAt, locale) ?? m.admin_users_never_signed_in() },
              { label: m.admin_user_detail_registered_ip(), value: summary.registeredIpAddress ? <span className="font-mono text-xs">{summary.registeredIpAddress}</span> : undefined },
              { label: m.admin_user_detail_registered_place(), value: place },
            ]} />
          </DetailSection> : null}

          {summary ? <AdminUserMoguInvite key={`mogu-${summary.id}`} userId={summary.id} /> : null}

          {summary ? <AiProcessAccess key={`ai-process-${summary.id}`} m={m} user={summary} /> : null}

          {summary ? <DetailSection collapsible title={m.admin_auth_user()}>
            <AdminUserAuthPanel embedded key={summary.id} userId={summary.id} />
          </DetailSection> : null}

          {isLoading ? <div className="grid gap-2 px-5 py-4"><Skeleton className="h-8 rounded-md" /><Skeleton className="h-8 rounded-md" /></div> : null}

          {detail ? <DetailSection collapsible count={detail.ipUsage.length} title={m.admin_user_detail_ip_usage()}>
            {detail.ipUsage.length === 0 ? <EmptyRow label={m.admin_user_detail_empty_ip_usage()} /> : detail.ipUsage.map((usage) => <DetailHistoryRow key={usage.ipAddress}
              primary={<span className="font-mono text-xs">{usage.ipAddress}</span>}
              secondary={`${formatPlace(usage) ?? m.admin_user_detail_unknown()} · ${m.admin_user_detail_last_seen()} ${formatDateTime(usage.lastSeenAt, locale)}`}
              meta={`${m.admin_user_detail_event_count()} ${formatNumber(usage.eventCount, locale)}`} />)}
          </DetailSection> : null}

          {detail ? <DetailSection collapsible count={detail.sessions.length} title={m.admin_user_detail_sessions()}>
            {detail.sessions.length === 0 ? <EmptyRow label={m.admin_user_detail_empty_sessions()} /> : detail.sessions.map((session) => <DetailHistoryRow key={session.id}
              primary={<span className="font-mono text-xs">{session.ipAddress ?? m.admin_user_detail_unknown()}</span>}
              secondary={[formatPlace(session) ?? m.admin_user_detail_unknown(), `${m.admin_user_detail_session_started()} ${formatDateTime(session.createdAt, locale)}`, session.userAgent].filter(Boolean).join(' · ')}
              meta={session.revokedAt ? m.admin_user_detail_session_revoked() : m.admin_user_detail_session_live()}
              {...(session.revokedAt ? {} : { tone: 'live' as const })} />)}
          </DetailSection> : null}

          {detail ? <DetailSection collapsible count={detail.authEvents.length} title={m.admin_user_detail_auth_events()}>
            {detail.authEvents.length === 0 ? <EmptyRow label={m.admin_user_detail_empty_auth_events()} /> : detail.authEvents.map((event) => <DetailHistoryRow key={event.id}
              primary={authEventLabel(event.kind, m)}
              secondary={<span className="font-mono">{event.ipAddress ?? m.admin_user_detail_unknown()}</span>}
              meta={formatDateTime(event.createdAt, locale)} />)}
          </DetailSection> : null}

          {summary ? <DetailSection collapsible title={m.admin_detail_identifiers()}>
            <DetailIdentifier label={m.admin_user_detail_user_id()} value={summary.id} />
            <DetailIdentifier label={m.admin_user_detail_account_id()} value={summary.accountId} />
            <DetailIdentifier label={m.admin_user_detail_username()} value={summary.username} />
          </DetailSection> : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** Only what is unusual about the account: an administrator, a restriction, a risk, granted AI detail. */
function UserFlags({ m, user }: { m: WebMessages; user: AdminUserSummary }) {
  const flags = [
    ...(user.role !== 'user' ? [{ key: 'role', label: roleLabel(user.role, m), tone: roleToneClassName(user.role) }] : []),
    ...(user.status !== 'active' ? [{ key: 'status', label: statusLabel(user.status, m), tone: statusToneClassName(user.status) }] : []),
    ...(user.riskStatus !== 'normal' ? [{ key: 'risk', label: riskLabel(user.riskStatus, m), tone: riskToneClassName(user.riskStatus) }] : []),
    ...(user.aiProcessVisible && user.role !== 'admin' ? [{ key: 'ai', label: m.admin_user_ai_process_badge(), tone: '' }] : []),
  ]
  if (!flags.length) return null
  return <div className="flex flex-wrap gap-1.5">
    {flags.map(flag => <Badge key={flag.key} className={cn('rounded-md', flag.tone)} variant="outline">{flag.label}</Badge>)}
  </div>
}

function EmptyRow({ label }: { label: string }) {
  return <p className="m-0 py-2 text-caption text-muted-foreground">{label}</p>
}

/**
 * Who may read how AI work was produced. Off for everyone by default; an administrator turns it on
 * for one user at a time. Administrators always can, so their switch stays on and explains why.
 */
function AiProcessAccess({ m, user }: { m: WebMessages; user: AdminUserSummary }) {
  const mutation = useAdminUserMutations(user.id).updateAiProcess
  const admin = user.role === 'admin'
  const checked = admin || (mutation.isPending ? mutation.variables?.visible ?? user.aiProcessVisible : user.aiProcessVisible)
  return (
    <DetailSection title={m.admin_user_ai_process_title()}>
      <label className={cn('flex items-start gap-3 rounded-md py-1', !admin && 'cursor-pointer')}>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="text-sm text-foreground">{m.admin_user_ai_process_label()}</span>
          <span className="text-xs leading-5 text-muted-foreground">
            {admin ? m.admin_user_ai_process_admin_hint() : m.admin_user_ai_process_hint()}
          </span>
        </span>
        <Switch
          aria-label={m.admin_user_ai_process_label()}
          checked={checked}
          className="mt-0.5"
          disabled={admin || mutation.isPending}
          onCheckedChange={(visible) => mutation.mutate({ visible })}
        />
      </label>
      {mutation.isError ? (
        <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(mutation.error)}</p>
      ) : null}
    </DetailSection>
  )
}
