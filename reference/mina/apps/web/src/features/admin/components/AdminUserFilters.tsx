import type { ReactNode } from 'react'

import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminFilterBar } from './AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from './AdminFilterSelect'
import {
  emptyAdminUserFilters,
  riskLabel,
  riskStatuses,
  roleLabel,
  sortLabel,
  statusLabel,
  userRoles,
  userSorts,
  userStatuses,
  type AdminUserFilterKey,
  type AdminUserFilterState,
} from '../domain/admin-user-domain'

interface AdminUserFiltersProps {
  actions?: ReactNode
  filters: AdminUserFilterState
  m: WebMessages
  onReset(): void
  onUpdate(key: AdminUserFilterKey, value: string): void
}

export function AdminUserFilters({ actions, filters, m, onReset, onUpdate }: AdminUserFiltersProps) {
  const active = (Object.keys(emptyAdminUserFilters) as AdminUserFilterKey[]).some(key => filters[key] !== emptyAdminUserFilters[key])
  return (
    <AdminFilterBar active={active} onReset={onReset} resetLabel={m.admin_users_filter_reset()} {...(actions ? { actions } : {})}
      search={<AdminSearchInput clearLabel={m.admin_users_filter_reset()} onChange={(value) => onUpdate('search', value)}
        placeholder={m.admin_users_search_placeholder()} value={filters.search} />}>
      <AdminFilterSelect
        allLabel={m.admin_users_filter_all()}
        label={m.admin_users_filter_role()}
        onChange={(value) => onUpdate('role', value)}
        options={userRoles.map((value) => ({ label: roleLabel(value, m), value }))}
        value={filters.role}
      />
      <AdminFilterSelect
        allLabel={m.admin_users_filter_all()}
        label={m.admin_users_filter_status()}
        onChange={(value) => onUpdate('status', value)}
        options={userStatuses.map((value) => ({ label: statusLabel(value, m), value }))}
        value={filters.status}
      />
      <AdminFilterSelect
        allLabel={m.admin_users_filter_all()}
        label={m.admin_users_filter_risk()}
        onChange={(value) => onUpdate('riskStatus', value)}
        options={riskStatuses.map((value) => ({ label: riskLabel(value, m), value }))}
        value={filters.riskStatus}
      />
      <AdminFilterSelect
        allLabel={m.admin_users_filter_all()}
        label={m.admin_users_filter_ai_process()}
        onChange={(value) => onUpdate('aiProcess', value)}
        options={[
          { label: m.admin_users_ai_process_allowed(), value: 'allowed' },
          { label: m.admin_users_ai_process_denied(), value: 'denied' },
        ]}
        value={filters.aiProcess}
      />
      <AdminFilterSelect
        label={m.admin_users_filter_sort()}
        onChange={(value) => onUpdate('sort', value)}
        options={userSorts.map((value) => ({ label: sortLabel(value, m), value }))}
        value={filters.sort}
      />
    </AdminFilterBar>
  )
}
