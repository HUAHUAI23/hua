import type { AdminTaskOwner, AdminTaskSort } from '@mina/contracts/modules/admin'
import type { AdminTaskListItem } from '@mina/contracts/modules/admin'
import { upstreamTitle } from '../../../components/settings/ai-upstreams'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { TaskKind, TaskMode, TaskStatus } from '@mina/contracts/modules/tasks'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** Radix Select rejects an empty string value, so "no filter" needs its own token. */
export const allFilterValue = '__all__'

export const taskKinds: TaskKind[] = ['image_generation', 'video_generation']
export const taskStatuses: TaskStatus[] = ['preparing', 'queued', 'running', 'succeeded', 'failed', 'cancelled']
export const taskModes: TaskMode[] = ['sync', 'async']
export const credentialSources: CredentialSource[] = ['system', 'user']
export const taskSorts: AdminTaskSort[] = [
  'created_desc',
  'created_asc',
  'cost_desc',
  'cost_asc',
  'duration_desc',
  'updated_desc',
]

/**
 * Every dimension the console filters on, as strings. The panel turns them into
 * a typed query; keeping the state stringly-typed is what lets one `onUpdate`
 * drive a dozen controls without a discriminated union per field.
 */
export interface AdminTaskFilterState {
  accountId: string
  costMax: string
  costMin: string
  createdFrom: string
  createdTo: string
  credentialSource: string
  kind: string
  mode: string
  model: string
  provider: string
  search: string
  sort: AdminTaskSort
  status: string
  userId: string
}

export const emptyAdminTaskFilters: AdminTaskFilterState = {
  accountId: '',
  costMax: '',
  costMin: '',
  createdFrom: '',
  createdTo: '',
  credentialSource: '',
  kind: '',
  mode: '',
  model: '',
  provider: '',
  search: '',
  sort: 'created_desc',
  status: '',
  userId: '',
}

export type AdminTaskFilterKey = keyof AdminTaskFilterState

export const taskKindLabel = (kind: TaskKind, m: WebMessages): string =>
  kind === 'video_generation' ? m.admin_tasks_kind_video_generation() : m.admin_tasks_kind_image_generation()

export const taskStatusLabel = (status: TaskStatus, m: WebMessages): string => {
  switch (status) {
    case 'preparing':
      return m.admin_tasks_status_preparing()
    case 'queued':
      return m.admin_tasks_status_queued()
    case 'running':
      return m.admin_tasks_status_running()
    case 'failed':
      return m.admin_tasks_status_failed()
    case 'cancelled':
      return m.admin_tasks_status_cancelled()
    default:
      return m.admin_tasks_status_succeeded()
  }
}

export const taskModeLabel = (mode: TaskMode, m: WebMessages): string =>
  mode === 'async' ? m.admin_tasks_mode_async() : m.admin_tasks_mode_sync()

export const credentialSourceLabel = (source: CredentialSource, m: WebMessages): string =>
  source === 'user' ? m.admin_tasks_credential_source_user() : m.admin_tasks_credential_source_system()

export const taskSortLabel = (sort: AdminTaskSort, m: WebMessages): string => {
  switch (sort) {
    case 'created_asc':
      return m.admin_tasks_sort_created_asc()
    case 'cost_desc':
      return m.admin_tasks_sort_cost_desc()
    case 'cost_asc':
      return m.admin_tasks_sort_cost_asc()
    case 'duration_desc':
      return m.admin_tasks_sort_duration_desc()
    case 'updated_desc':
      return m.admin_tasks_sort_updated_desc()
    default:
      return m.admin_tasks_sort_created_desc()
  }
}

/**
 * Tone classes, not colors: `destructive` marks a run that cost the user
 * something and produced nothing, `warning` a run still holding a reservation,
 * and everything settled stays in the neutral ink the rest of the product uses.
 */
export const taskStatusToneClassName = (status: TaskStatus): string => {
  switch (status) {
    case 'failed':
      return 'border-destructive/30 bg-destructive/10 text-destructive'
    case 'preparing':
    case 'queued':
    case 'running':
      return 'border-warning/30 bg-warning/10 text-warning'
    case 'succeeded':
      return 'border-success/30 bg-success/10 text-success'
    default:
      return 'border-border bg-surface-container-high text-foreground-secondary'
  }
}

export const taskOwnerName = (owner: AdminTaskOwner, m: WebMessages): string =>
  owner.displayName || owner.username || owner.email || owner.accountId || m.admin_tasks_detail_unknown()

/** Sub-second runs read as "0s"; anything longer keeps one useful unit. */
export const formatDuration = (durationMs: number | undefined, locale: MinaLocale): string | undefined => {
  if (durationMs === undefined) {
    return undefined
  }
  const seconds = durationMs / 1000
  if (seconds < 60) {
    return `${formatNumber(Math.round(seconds * 10) / 10, locale)}s`
  }
  const minutes = Math.floor(seconds / 60)
  return `${formatNumber(minutes, locale)}m ${formatNumber(Math.round(seconds - minutes * 60), locale)}s`
}

export const formatCost = (value: number | undefined, locale: MinaLocale): string | undefined =>
  value === undefined ? undefined : formatNumber(Math.round(value * 1_000_000) / 1_000_000, locale)

export const taskCredentialLabel = (item: Pick<AdminTaskListItem, 'credentialSource' | 'credentialUpstream'>, m: WebMessages): string => {
  const source = credentialSourceLabel(item.credentialSource, m)
  return item.credentialSource === 'user' && item.credentialUpstream ? `${source} · ${upstreamTitle(item.credentialUpstream, m)}` : source
}
