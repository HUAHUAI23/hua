import type { RiskStatus, UserRole, UserStatus } from '@mina/contracts/modules/accounts'
import type { AdminAuthEventKind, AdminUserSort, AdminUserSummary } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** Radix Select rejects an empty string value, so "no filter" needs its own token. */
export const allFilterValue = '__all__'

export const userRoles: UserRole[] = ['user', 'operator', 'admin']
export const userStatuses: UserStatus[] = ['active', 'restricted', 'blocked']
export const riskStatuses: RiskStatus[] = ['normal', 'suspicious', 'blocked']
export const userSorts: AdminUserSort[] = [
  'created_desc',
  'created_asc',
  'last_login_desc',
  'credit_desc',
  'credit_asc',
]

export interface AdminUserFilterState {
  aiProcess: string
  riskStatus: string
  role: string
  search: string
  sort: AdminUserSort
  status: string
}

export const emptyAdminUserFilters: AdminUserFilterState = {
  aiProcess: '',
  riskStatus: '',
  role: '',
  search: '',
  sort: 'created_desc',
  status: '',
}

export type AdminUserFilterKey = keyof AdminUserFilterState

export const roleLabel = (role: UserRole, m: WebMessages): string =>
  role === 'admin' ? m.admin_users_role_admin() : role === 'operator' ? m.admin_users_role_operator() : m.admin_users_role_user()

export const statusLabel = (status: UserStatus, m: WebMessages): string => {
  switch (status) {
    case 'blocked':
      return m.admin_users_status_blocked()
    case 'restricted':
      return m.admin_users_status_restricted()
    default:
      return m.admin_users_status_active()
  }
}

export const riskLabel = (risk: RiskStatus, m: WebMessages): string => {
  switch (risk) {
    case 'blocked':
      return m.admin_users_risk_blocked()
    case 'suspicious':
      return m.admin_users_risk_suspicious()
    default:
      return m.admin_users_risk_normal()
  }
}

export const sortLabel = (sort: AdminUserSort, m: WebMessages): string => {
  switch (sort) {
    case 'created_asc':
      return m.admin_users_sort_created_asc()
    case 'last_login_desc':
      return m.admin_users_sort_last_login_desc()
    case 'credit_desc':
      return m.admin_users_sort_credit_desc()
    case 'credit_asc':
      return m.admin_users_sort_credit_asc()
    default:
      return m.admin_users_sort_created_desc()
  }
}

export const authEventLabel = (kind: AdminAuthEventKind, m: WebMessages): string => {
  switch (kind) {
    case 'register_attempt':
      return m.admin_auth_event_register_attempt()
    case 'register_success':
      return m.admin_auth_event_register_success()
    case 'register_blocked':
      return m.admin_auth_event_register_blocked()
    case 'login_failure':
      return m.admin_auth_event_login_failure()
    case 'login_locked':
      return m.admin_auth_event_login_locked()
    case 'ip_blocked':
      return m.admin_auth_event_ip_blocked()
    case 'admin_moderation':
      return m.admin_auth_event_admin_moderation()
    default:
      return m.admin_auth_event_login_success()
  }
}

/**
 * Tone classes, not colors: `destructive` marks the states that stop an account
 * working, `warning` the ones that only restrict it, and everything normal
 * stays in the neutral ink the rest of the product uses.
 */
export const statusToneClassName = (status: UserStatus): string => {
  switch (status) {
    case 'blocked':
      return 'border-destructive/30 bg-destructive/10 text-destructive'
    case 'restricted':
      return 'border-warning/30 bg-warning/10 text-warning'
    default:
      return 'border-border bg-surface-container-high text-foreground-secondary'
  }
}

export const riskToneClassName = (risk: RiskStatus): string => {
  switch (risk) {
    case 'blocked':
      return 'border-destructive/30 bg-destructive/10 text-destructive'
    case 'suspicious':
      return 'border-warning/30 bg-warning/10 text-warning'
    default:
      return 'border-border bg-surface-container-high text-foreground-secondary'
  }
}

export const roleToneClassName = (role: UserRole): string =>
  role === 'admin'
    ? 'border-primary/30 bg-primary/10 text-primary'
    : role === 'operator'
      ? 'border-border bg-muted text-foreground'
      : 'border-border bg-surface-container-high text-foreground-secondary'

export const userDisplayName = (user: AdminUserSummary): string =>
  user.displayName || user.username || user.email || user.phone || user.id

export const formatDateTime = (value: string | undefined, locale: MinaLocale): string | undefined => {
  if (!value) {
    return undefined
  }
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(parsed)
    : undefined
}

export const formatCredit = (value: number, locale: MinaLocale): string => formatNumber(value, locale)

/** "Beijing, CN" from whichever of city/region/country the request carried. */
export const formatPlace = (place: {
  city?: string | undefined
  country?: string | undefined
  region?: string | undefined
}): string | undefined => {
  const parts = [place.city, place.region, place.country].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : undefined
}
