import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type {
  AdminUserBlockFilter,
  AdminUserListQuery,
  AdminUserSummary,
  UnblockAdminUserInput,
} from '@mina/contracts/modules/admin'
import { formatNumber } from '@mina/i18n'
import { ShieldCheck, ShieldOff } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useNavigate } from '@tanstack/react-router'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { useAuth } from '../../auth/components/auth-provider'
import { useAdminUserDetail, useAdminUserMutations, useAdminUsers } from '../hooks/use-admin-users'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import {
  blacklistSort,
  blockFilterLabel,
  blockFilters,
  blockReleaseLabel,
  isLapsedBlock,
  isPermanentBlock,
} from '../domain/admin-blacklist-domain'
import { formatDateTime, userDisplayName } from '../domain/admin-user-domain'
import { AdminDataTable, type AdminTableColumns } from './AdminDataTable'
import { AdminPageShell } from './AdminPageShell'
import { AdminFilterBar } from './AdminFilterBar'
import { AdminSearchInput } from './AdminFilterSelect'
import { AdminUserDetailSheet } from './AdminUserDetailSheet'
import { AdminUserUnblockDialog } from './AdminUserBlockDialogs'

const pageSize = 20

/**
 * Every account that cannot sign in, ordered by when it comes back. It is a
 * separate destination from the user console on purpose: moderating an account
 * and reviewing who is currently banned are different jobs, and the second one
 * wants a countdown column the general user table has no room for.
 */
export function AdminBlacklistPanel() {
  const { locale, messages: m } = useI18n()
  const { user: currentUser } = useAuth()
  const navigate = useNavigate()
  const isAdmin = currentUser?.role === 'admin'

  const [block, setBlock] = useState<AdminUserBlockFilter>('in_force')
  const [search, setSearch] = useState('')
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [selectedUser, setSelectedUser] = useState<AdminUserSummary | undefined>(undefined)
  const [unblockTarget, setUnblockTarget] = useState<AdminUserSummary | undefined>(undefined)
  const debouncedSearch = useDebouncedFilter(search)

  const query = useMemo<AdminUserListQuery>(() => ({
    block,
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    sort: blacklistSort,
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
  }), [block, debouncedSearch, pagination.pageIndex, pagination.pageSize])

  const usersQuery = useAdminUsers(query, isAdmin)
  const detailQuery = useAdminUserDetail(selectedUser?.id)
  const mutations = useAdminUserMutations(unblockTarget?.id)

  useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
  }, [block, debouncedSearch])

  const openUnblock = useCallback((user: AdminUserSummary) => setUnblockTarget(user), [])

  const columns = useMemo<AdminTableColumns<AdminUserSummary>>(() => [
    {
      accessorKey: 'id',
      cell: ({ row }) => (
        <IdentityCell m={m} onOpen={(user) => setSelectedUser(user)} user={row.original} />
      ),
      header: m.admin_blacklist_table_user(),
    },
    {
      accessorKey: 'blockedUntil',
      cell: ({ row }) => (
        <Badge
          className={cn(
            'rounded-md',
            isPermanentBlock(row.original)
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : 'border-warning/30 bg-warning/10 text-warning',
          )}
          variant="outline"
        >
          {isPermanentBlock(row.original)
            ? m.admin_blacklist_type_permanent()
            : m.admin_blacklist_type_temporary()}
        </Badge>
      ),
      header: m.admin_blacklist_table_type(),
    },
    {
      id: 'release',
      cell: ({ row }) => (
        <div className="grid gap-0.5">
          <span
            className={cn(
              'text-sm',
              isLapsedBlock(row.original) ? 'text-muted-foreground' : 'text-foreground-secondary',
            )}
          >
            {blockReleaseLabel(row.original, locale, m)}
          </span>
          <span className="text-xs text-muted-foreground">
            {formatDateTime(row.original.blockedUntil, locale) ?? ''}
          </span>
        </div>
      ),
      header: m.admin_blacklist_table_remaining(),
    },
    {
      accessorKey: 'blockedReason',
      cell: ({ row }) => (
        <span
          className={cn(
            'line-clamp-2 text-sm',
            row.original.blockedReason ? 'text-foreground-secondary' : 'text-muted-foreground',
          )}
        >
          {row.original.blockedReason ?? m.admin_blacklist_no_reason()}
        </span>
      ),
      header: m.admin_blacklist_table_reason(),
    },
    {
      accessorKey: 'blockedAt',
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.blockedAt, locale) ?? ''}
        </span>
      ),
      header: m.admin_blacklist_table_blocked_at(),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            onClick={(event) => {
              event.stopPropagation()
              openUnblock(row.original)
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <ShieldCheck aria-hidden="true" />
            {m.admin_blacklist_action_unblock()}
          </Button>
        </div>
      ),
      header: () => <span className="sr-only">{m.admin_blacklist_table_actions()}</span>,
    },
  ], [locale, m, openUnblock])

  return (
    <AdminPageShell description={m.admin_blacklist_description()} title={m.admin_blacklist_title()}>
      <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
        <AdminFilterBar active={Boolean(search)} onReset={() => setSearch('')} resetLabel={m.admin_users_filter_reset()}
          search={<AdminSearchInput clearLabel={m.admin_users_filter_reset()} onChange={setSearch} placeholder={m.admin_blacklist_search_placeholder()} value={search} />}>
          <ToggleGroup type="single" size="sm" aria-label={m.admin_blacklist_title()} className="gap-0.5 rounded-md bg-muted p-0.5"
            value={block} onValueChange={value => { if (value) setBlock(value as typeof block) }}>
            {blockFilters.map((filter) => <ToggleGroupItem key={filter} value={filter}
              className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
              {blockFilterLabel(filter, m)}
            </ToggleGroupItem>)}
          </ToggleGroup>
        </AdminFilterBar>

        <AdminDataTable
          columns={columns}
          emptyLabel={m.admin_blacklist_table_empty()}
          {...(usersQuery.isError
            ? { errorMessage: getErrorMessage(usersQuery.error, m.admin_blacklist_list_error()) }
            : {})}
          headerAction={usersQuery.isFetching && !usersQuery.isLoading
            ? <span className="text-xs text-muted-foreground">{m.admin_blacklist_refreshing()}</span>
            : null}
          isFetching={usersQuery.isFetching}
          isLoading={usersQuery.isLoading}
          items={usersQuery.data?.items ?? []}
          locale={locale}
          minWidthClassName="min-w-[56rem]"
          nextLabel={m.admin_blacklist_page_next()}
          onPaginationChange={setPagination}
          onRowSelect={(user) => setSelectedUser(user)}
          pageLabel={(page, pageCount) => m.admin_blacklist_page_label({ page, pageCount })}
          pagination={pagination}
          previousLabel={m.admin_blacklist_page_previous()}
          rowCountLabel={m.admin_blacklist_table_count({
            total: formatNumber(usersQuery.data?.totalCount ?? 0, locale),
          })}
          totalCount={usersQuery.data?.totalCount ?? 0}
        />
      </section>

      <AdminUserDetailSheet
        detail={detailQuery.data}
        {...(detailQuery.isError
          ? { errorMessage: getErrorMessage(detailQuery.error, m.admin_user_detail_error()) }
          : {})}
        isLoading={detailQuery.isLoading}
        locale={locale}
        m={m}
        onOpenBilling={(userId) => void navigate({ search: { userId }, to: '/admin/billing' })}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedUser(undefined)
          }
        }}
        onOpenStorage={(userId) => void navigate({ search: { userId }, to: '/admin/storage' })}
        user={selectedUser}
      />

      <AdminUserUnblockDialog
        {...(mutations.unblock.isError
          ? { errorMessage: getErrorMessage(mutations.unblock.error, m.admin_action_error()) }
          : {})}
        isPending={mutations.unblock.isPending}
        m={m}
        onClose={() => {
          setUnblockTarget(undefined)
          mutations.unblock.reset()
        }}
        onSubmit={(input: UnblockAdminUserInput) => {
          mutations.unblock.mutate(input, {
            onSuccess: () => {
              toast.success(m.admin_action_success())
              setUnblockTarget(undefined)
            },
          })
        }}
        user={unblockTarget}
      />
    </AdminPageShell>
  )
}

function IdentityCell({
  m,
  onOpen,
  user,
}: {
  m: ReturnType<typeof useI18n>['messages']
  onOpen(user: AdminUserSummary): void
  user: AdminUserSummary
}) {
  const name = userDisplayName(user)

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-7 flex-none items-center justify-center rounded-full text-micro font-medium text-white"
        style={{ backgroundColor: presenceColorForKey(user.id) }}
      >
        <ShieldOff className="size-3.5" />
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
        <span className="truncate font-medium text-foreground">{name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {[user.username ? `@${user.username}` : '', user.email ?? user.phone].filter(Boolean).join(' · ')}
        </span>
      </button>
    </div>
  )
}
