import { useMemo } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
import { formatDate, formatNumber, type MinaLocale } from '@mina/i18n'
import { BadgeCheck, Ban, CircleDot, Zap, HardDrive, LogIn, MoreHorizontal, ShieldAlert, ShieldCheck, UserCog, Wallet } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { AdminDataTable, type AdminTableColumns } from './AdminDataTable'
import {
  formatCredit,
  formatDateTime,
  formatPlace,
  riskLabel,
  riskToneClassName,
  roleLabel,
  statusLabel,
  statusToneClassName,
  userDisplayName,
} from '../domain/admin-user-domain'

/**
 * `billing` and `storage` open the matching console for that user rather than
 * a dialog; the panel routes them. They live in the same menu because an
 * operator moderating an account reaches for them from the same row.
 */
export type AdminUserAction =
  | 'billing'
  | 'block'
  | 'impersonate'
  | 'credits'
  | 'membership'
  | 'risk'
  | 'role'
  | 'status'
  | 'storage'
  | 'unblock'

interface AdminUsersTableProps {
  errorMessage?: string
  isFetching: boolean
  isLoading: boolean
  items: AdminUserSummary[]
  locale: MinaLocale
  m: WebMessages
  onAction(action: AdminUserAction, user: AdminUserSummary): void
  onPaginationChange(value: PaginationState): void
  onRowSelect(user: AdminUserSummary): void
  pagination: PaginationState
  /** The tier column and action exist only while growth is on. */
  showMembership?: boolean
  totalCount: number
}

export function AdminUsersTable({
  errorMessage,
  isFetching,
  isLoading,
  items,
  locale,
  m,
  onAction,
  onPaginationChange,
  onRowSelect,
  pagination,
  showMembership = false,
  totalCount,
}: AdminUsersTableProps) {
  const columns = useMemo<AdminTableColumns<AdminUserSummary>>(() => [
    {
      accessorKey: 'email',
      cell: ({ row }) => <UserIdentityCell m={m} onOpen={onRowSelect} user={row.original} />,
      header: m.admin_users_table_user(),
    },
    {
      // One column for what is unusual about an account; an ordinary one reads as a quiet dash.
      id: 'state',
      cell: ({ row }) => <AccountStateCell m={m} user={row.original} />,
      header: m.admin_users_table_status(),
    },
    ...(showMembership ? [{
      id: 'membership',
      cell: ({ row }) => row.original.membershipTierName
        ? (
            <div className="grid gap-0.5">
              <span className="text-foreground">{row.original.membershipTierName}</span>
              {row.original.membershipExpiresAt
                ? <span className="text-xs text-muted-foreground tabular-nums">{m.growth_member_until({ date: formatDate(row.original.membershipExpiresAt, locale) })}</span>
                : null}
            </div>
          )
        : <span className="text-muted-foreground">{m.growth_member_default_short()}</span>,
      header: m.growth_member_column(),
    } satisfies AdminTableColumns<AdminUserSummary>[number]] : []),
    {
      accessorKey: 'accountCreditBalance',
      cell: ({ row }) => (
        <span
          className={cn(
            'tabular-nums',
            row.original.accountCreditBalance > 0 ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {formatCredit(row.original.accountCreditBalance, locale)}
        </span>
      ),
      header: () => <span className="block text-right">{m.admin_users_table_credit()}</span>,
    },
    {
      id: 'origin',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="font-mono text-xs text-foreground-secondary">
            {row.original.registeredIpAddress ?? m.admin_user_detail_unknown()}
          </span>
          <span className="text-xs text-muted-foreground">
            {formatPlace({
              ...(row.original.registeredCity ? { city: row.original.registeredCity } : {}),
              ...(row.original.registeredCountry ? { country: row.original.registeredCountry } : {}),
              ...(row.original.registeredRegion ? { region: row.original.registeredRegion } : {}),
            }) ?? m.admin_user_detail_unknown()}
          </span>
        </div>
      ),
      header: m.admin_users_table_origin(),
    },
    {
      id: 'lastSeen',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span className="text-foreground-secondary">
            {formatDateTime(row.original.lastLoginAt, locale) ?? m.admin_users_never_signed_in()}
          </span>
          <span className="text-xs text-muted-foreground">
            {m.admin_users_sessions_active({ count: row.original.sessionCount })}
          </span>
        </div>
      ),
      header: m.admin_users_table_last_seen(),
    },
    {
      id: 'actions',
      cell: ({ row }) => <RowActions m={m} onAction={onAction} showMembership={showMembership} user={row.original} />,
      header: () => <span className="sr-only">{m.admin_users_table_actions()}</span>,
    },
  ], [locale, m, onAction, onRowSelect, showMembership])

  return (
    <AdminDataTable
      alignRightColumnIds={['accountCreditBalance']}
      columns={columns}
      emptyLabel={m.admin_users_table_empty()}
      {...(errorMessage ? { errorMessage } : {})}
      headerAction={isFetching && !isLoading
        ? <span className="text-xs text-muted-foreground">{m.admin_users_refreshing()}</span>
        : null}
      isFetching={isFetching}
      isLoading={isLoading}
      items={items}
      locale={locale}
      nextLabel={m.admin_users_page_next()}
      onPaginationChange={onPaginationChange}
      onRowSelect={onRowSelect}
      pageLabel={(page, pageCount) => m.admin_users_page_label({ page, pageCount })}
      pagination={pagination}
      previousLabel={m.admin_users_page_previous()}
      rowCountLabel={m.admin_users_table_count({ total: formatNumber(totalCount, locale) })}
      totalCount={totalCount}
    />
  )
}

const toneBadgeClassName = 'rounded-md'

/** The username sign-up assigns when the person chose none: `u_` and a long hex id. */
const generatedUsername = /^u_[0-9a-f]{16,}$/i

/** Access and risk, shown only where they differ from normal. */
function AccountStateCell({ m, user }: { m: WebMessages; user: AdminUserSummary }) {
  const flags = [
    ...(user.status !== 'active' ? [{ key: 'status', label: statusLabel(user.status, m), tone: statusToneClassName(user.status) }] : []),
    ...(user.riskStatus !== 'normal' ? [{ key: 'risk', label: riskLabel(user.riskStatus, m), tone: riskToneClassName(user.riskStatus) }] : []),
  ]
  if (!flags.length) return <span className="text-xs text-muted-foreground">{statusLabel('active', m)}</span>
  return <span className="flex flex-wrap gap-1">
    {flags.map(flag => <Badge key={flag.key} className={cn(toneBadgeClassName, flag.tone)} variant="outline">{flag.label}</Badge>)}
  </span>
}

/**
 * The identity block, not the uploaded avatar: reading a user's avatar needs a
 * resource both parties share, which an administrator browsing every account
 * does not have. The id-derived color is the same one the user carries in
 * presence, so a row still reads as that person.
 */
function UserIdentityCell({
  m,
  onOpen,
  user,
}: {
  m: WebMessages
  onOpen(user: AdminUserSummary): void
  user: AdminUserSummary
}) {
  const name = userDisplayName(user)
  const initials = name.slice(0, 2).toUpperCase()

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-7 flex-none items-center justify-center rounded-full text-micro font-medium text-white"
        style={{ backgroundColor: presenceColorForKey(user.id) }}
      >
        {initials}
      </span>
      <button
        aria-label={`${m.admin_users_action_open()}: ${name}`}
        className="grid min-w-0 gap-0.5 rounded-sm border-0 bg-transparent p-0 text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        onClick={(event) => {
          event.stopPropagation()
          onOpen(user)
        }}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-foreground">{name}</span>
          {user.role === 'admin' ? <span className="shrink-0 rounded-sm bg-foreground px-1 text-micro leading-4 text-background">{roleLabel('admin', m)}</span>
            : user.role === 'operator' ? <span className="shrink-0 rounded-sm border border-border px-1 text-micro leading-4 text-foreground-secondary">{roleLabel('operator', m)}</span> : null}
        </span>
        {user.aiProcessVisible && user.role !== 'admin' ? <span className="text-xs text-muted-foreground">{m.admin_user_ai_process_badge()}</span> : null}
        {/* A chosen username and how to reach the person; a generated "u_…" username is noise and stays out. */}
        <span className="truncate text-xs text-muted-foreground">
          {[user.username && !generatedUsername.test(user.username) ? `@${user.username}` : '', user.email ?? user.phone].filter(Boolean).join(' · ')
            || (user.username ? `@${user.username}` : '')}
        </span>
      </button>
    </div>
  )
}

function RowActions({
  m,
  onAction,
  showMembership,
  user,
}: {
  m: WebMessages
  onAction(action: AdminUserAction, user: AdminUserSummary): void
  showMembership: boolean
  user: AdminUserSummary
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={m.admin_users_action_menu()}
          className="ml-auto"
          onClick={(event) => event.stopPropagation()}
          size="icon"
          type="button"
          variant="ghost"
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 p-1" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('billing', user)}>
          <Wallet aria-hidden="true" />
          {m.admin_users_action_billing()}
        </DropdownMenuItem>
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('storage', user)}>
          <HardDrive aria-hidden="true" />
          {m.admin_users_action_storage()}
        </DropdownMenuItem>
        {/* Both user roles can be entered; blocked accounts match the API guard. */}
        {user.status === 'blocked' ? null : (
          <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('impersonate', user)}>
            <LogIn aria-hidden="true" />
            {m.admin_users_action_impersonate()}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('credits', user)}>
          <Zap aria-hidden="true" />
          {m.admin_users_action_credits()}
        </DropdownMenuItem>
        {showMembership ? (
          <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('membership', user)}>
            <BadgeCheck aria-hidden="true" />
            {m.growth_member_action()}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('risk', user)}>
          <ShieldAlert aria-hidden="true" />
          {m.admin_users_action_risk()}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* The blacklist is the one-step action; the status control below is
            the general one, and it is where `restricted` still lives. */}
        {user.status === 'blocked' ? (
          <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('unblock', user)}>
            <ShieldCheck aria-hidden="true" />
            {m.admin_users_action_unblock()}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            className={cn(actionItemClassName, 'text-destructive focus:text-destructive')}
            onSelect={() => onAction('block', user)}
          >
            <Ban aria-hidden="true" />
            {m.admin_users_action_block()}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('status', user)}>
          <CircleDot aria-hidden="true" />
          {m.admin_users_action_status()}
        </DropdownMenuItem>
        <DropdownMenuItem className={actionItemClassName} onSelect={() => onAction('role', user)}>
          <UserCog aria-hidden="true" />
          {m.admin_users_action_role()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const actionItemClassName =
  'h-8 cursor-pointer gap-2 rounded-sm px-2 text-sm text-foreground-secondary focus:bg-accent focus:text-foreground'
