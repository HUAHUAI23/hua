import { CreateUserDialog } from './CreateUserDialog'
import { AdminUserMembershipDialog } from '../../growth/components/AdminUserMembershipDialog'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { PaginationState } from '@tanstack/react-table'
import type { RiskStatus, UserRole, UserStatus } from '@mina/contracts/modules/accounts'
import type { AdminUserListQuery, AdminUserSummary } from '@mina/contracts/modules/admin'
import { toast } from 'sonner'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { useAdminImpersonationLinks, useAdminImpersonationMutations } from '../hooks/use-admin-impersonation'
import { useAdminUserDetail, useAdminUserMutations, useAdminUsers } from '../hooks/use-admin-users'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import {
  allFilterValue,
  emptyAdminUserFilters,
  type AdminUserFilterKey,
  type AdminUserFilterState,
} from '../domain/admin-user-domain'
import { AdminPageShell } from './AdminPageShell'
import { AdminUserActionDialog } from './AdminUserActionDialogs'
import { AdminImpersonationDialog } from './AdminImpersonationDialog'
import { AdminUserBlockDialog, AdminUserUnblockDialog } from './AdminUserBlockDialogs'
import { AdminUserFilters } from './AdminUserFilters'
import { AdminUserDetailSheet } from './AdminUserDetailSheet'
import { AdminUsersTable, type AdminUserAction } from './AdminUsersTable'

const pageSize = 20

export function AdminUsersPanel() {
  const { locale, messages: m } = useI18n()
  const navigate = useNavigate()
  const { user: currentUser } = useAuth()
  const isAdmin = currentUser?.role === 'admin'

  const [filters, setFilters] = useState<AdminUserFilterState>(emptyAdminUserFilters)
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [selectedUser, setSelectedUser] = useState<AdminUserSummary | undefined>(undefined)
  const [action, setAction] = useState<AdminUserAction | undefined>(undefined)
  const [actionUser, setActionUser] = useState<AdminUserSummary | undefined>(undefined)
  const debouncedSearch = useDebouncedFilter(filters.search)

  const query = useMemo<AdminUserListQuery>(() => ({
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    sort: filters.sort,
    ...(filters.aiProcess ? { aiProcess: filters.aiProcess as 'allowed' | 'denied' } : {}),
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(filters.role ? { role: filters.role as UserRole } : {}),
    ...(filters.status ? { status: filters.status as UserStatus } : {}),
    ...(filters.riskStatus ? { riskStatus: filters.riskStatus as RiskStatus } : {}),
  }), [
    debouncedSearch,
    filters.aiProcess,
    filters.riskStatus,
    filters.role,
    filters.sort,
    filters.status,
    pagination.pageIndex,
    pagination.pageSize,
  ])

  // The token is deliberately component state and nothing else: it is never
  // cached, persisted or refetched, so closing the dialog is the end of it.
  const [issuedLink, setIssuedLink] = useState<{ expiresAt: string; token: string } | undefined>(undefined)

  const usersQuery = useAdminUsers(query, isAdmin)
  const detailQuery = useAdminUserDetail(selectedUser?.id)
  const mutations = useAdminUserMutations(actionUser?.id)
  const growthEnabled = usePublicAiPlatformSettings().data?.growthEnabled === true
  const impersonationUser = action === 'impersonate' ? actionUser : undefined
  const impersonationLinks = useAdminImpersonationLinks(impersonationUser?.id)
  const impersonation = useAdminImpersonationMutations(impersonationUser?.id)

  // A narrowed filter can leave the operator past the last page of the new result.
  useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
  }, [debouncedSearch, filters.aiProcess, filters.riskStatus, filters.role, filters.sort, filters.status])

  const updateFilter = (key: AdminUserFilterKey, value: string) => {
    setFilters((current) => ({ ...current, [key]: value === allFilterValue ? '' : value }))
  }

  const openUserConsole = useCallback((console: 'billing' | 'storage', userId: string) => {
    void navigate({
      search: { userId },
      to: console === 'billing' ? '/admin/billing' : '/admin/storage',
    })
  }, [navigate])

  const closeAction = () => {
    setAction(undefined)
    setActionUser(undefined)
    setIssuedLink(undefined)
    impersonation.create.reset()
    impersonation.revoke.reset()
    mutations.adjustCredits.reset()
    mutations.block.reset()
    mutations.unblock.reset()
    mutations.updateRisk.reset()
    mutations.updateRole.reset()
    mutations.updateStatus.reset()
  }

  const onMutated = () => {
    toast.success(m.admin_action_success())
    closeAction()
  }

  // Stable, because the table memoizes its column definitions on these
  // callbacks: a fresh closure per render rebuilds every column, remounts the
  // rows, and tears down an open row menu the instant it opens.
  const openAction = useCallback((nextAction: AdminUserAction, user: AdminUserSummary) => {
    // Billing and storage are consoles of their own, deep-linked by user, not
    // dialogs — moderating an account and reading its ledger are different jobs.
    if (nextAction === 'billing' || nextAction === 'storage') {
      openUserConsole(nextAction, user.id)
      return
    }
    setAction(nextAction)
    setActionUser(user)
  }, [openUserConsole])

  const activeMutation = action === 'credits'
    ? mutations.adjustCredits
    : action === 'risk'
      ? mutations.updateRisk
      : action === 'role'
        ? mutations.updateRole
        : mutations.updateStatus

  return (
    <AdminPageShell description={m.admin_users_description()} title={m.admin_users_title()}>
      <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
        <AdminUserFilters
          actions={<CreateUserDialog onCreated={() => { setFilters(emptyAdminUserFilters); setPagination({ pageIndex: 0, pageSize }) }} />}
          filters={filters}
          m={m}
          onReset={() => setFilters(emptyAdminUserFilters)}
          onUpdate={updateFilter}
        />

        <AdminUsersTable
          {...(usersQuery.isError
            ? { errorMessage: getErrorMessage(usersQuery.error, m.admin_users_table_error()) }
            : {})}
          isFetching={usersQuery.isFetching}
          isLoading={usersQuery.isLoading}
          items={usersQuery.data?.items ?? []}
          locale={locale}
          m={m}
          onAction={openAction}
          onPaginationChange={setPagination}
          onRowSelect={setSelectedUser}
          pagination={pagination}
          showMembership={growthEnabled}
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
        onOpenBilling={(userId) => openUserConsole('billing', userId)}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedUser(undefined)
          }
        }}
        onOpenStorage={(userId) => openUserConsole('storage', userId)}
        user={selectedUser}
      />

      <AdminImpersonationDialog
        activeLinks={impersonationLinks.data ?? []}
        {...(impersonation.create.isError
          ? { createErrorMessage: getErrorMessage(impersonation.create.error, m.admin_action_error()) }
          : {})}
        isCreating={impersonation.create.isPending}
        isRevoking={impersonation.revoke.isPending}
        issued={issuedLink}
        locale={locale}
        m={m}
        onClose={closeAction}
        onCreate={(input) => {
          impersonation.create.mutate(input, {
            onSuccess: (link) => setIssuedLink({ expiresAt: link.expiresAt, token: link.token }),
          })
        }}
        onRevoke={(grantId) => impersonation.revoke.mutate(grantId)}
        user={impersonationUser}
      />

      <AdminUserBlockDialog
        {...(mutations.block.isError
          ? { errorMessage: getErrorMessage(mutations.block.error, m.admin_action_error()) }
          : {})}
        isPending={mutations.block.isPending}
        locale={locale}
        m={m}
        onClose={closeAction}
        onSubmit={(input) => mutations.block.mutate(input, { onSuccess: onMutated })}
        user={action === 'block' ? actionUser : undefined}
      />

      <AdminUserUnblockDialog
        {...(mutations.unblock.isError
          ? { errorMessage: getErrorMessage(mutations.unblock.error, m.admin_action_error()) }
          : {})}
        isPending={mutations.unblock.isPending}
        m={m}
        onClose={closeAction}
        onSubmit={(input) => mutations.unblock.mutate(input, { onSuccess: onMutated })}
        user={action === 'unblock' ? actionUser : undefined}
      />

      <AdminUserMembershipDialog user={action === 'membership' ? actionUser : undefined} onClose={closeAction} />

      <AdminUserActionDialog
        action={action}
        {...(activeMutation.isError
          ? { errorMessage: getErrorMessage(activeMutation.error, m.admin_action_error()) }
          : {})}
        isPending={activeMutation.isPending}
        locale={locale}
        m={m}
        onClose={closeAction}
        onSubmitCredits={(input) => mutations.adjustCredits.mutate(input, { onSuccess: onMutated })}
        onSubmitRisk={(input) => mutations.updateRisk.mutate(input, { onSuccess: onMutated })}
        onSubmitRole={(input) => mutations.updateRole.mutate(input, { onSuccess: onMutated })}
        onSubmitStatus={(input) => mutations.updateStatus.mutate(input, { onSuccess: onMutated })}
        user={actionUser}
      />
    </AdminPageShell>
  )
}
