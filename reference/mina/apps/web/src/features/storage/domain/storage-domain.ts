import type {
  MediaObjectKind,
  MediaObjectOrigin,
  MediaObjectPurpose,
  MediaObjectStatus,
} from '@mina/contracts/modules/media/media-object'
import type {
  StorageLifecycleState,
  StorageObject,
  StorageObjectSort,
  StorageObjectStateFilter,
  StorageReferenceSurface,
} from '@mina/contracts/modules/storage'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** The administration console's older name for the same sort options. */
export type AdminStorageObjectSort = StorageObjectSort

export const mediaKinds: MediaObjectKind[] = ['image', 'video', 'audio', 'file']
export const mediaStatuses: MediaObjectStatus[] = ['uploading', 'ready', 'failed', 'deleted']
export const mediaOrigins: MediaObjectOrigin[] = [
  'user_upload',
  'task_output',
  'external_import',
  'system_generated',
]
export const mediaPurposes: MediaObjectPurpose[] = [
  'workflow_slot',
  'task_input',
  'task_output',
  'temporary',
  'preview',
  'chat_attachment',
  'public_library',
  'asset_library',
  'story_asset',
]
export const storageObjectSorts: StorageObjectSort[] = [
  'created_desc',
  'created_asc',
  'size_desc',
  'size_asc',
]

export interface AdminStorageFilterState {
  kind: string
  minBytes: string
  origin: string
  purpose: string
  search: string
  sort: AdminStorageObjectSort
  /** Which lifecycle states the list covers; the default is the live set. */
  state: StorageObjectStateFilter
  status: string
}

export const emptyAdminStorageFilters: AdminStorageFilterState = {
  kind: '',
  minBytes: '',
  origin: '',
  purpose: '',
  search: '',
  sort: 'created_desc',
  state: 'live',
  status: '',
}

export type AdminStorageFilterKey = keyof AdminStorageFilterState

export const mediaKindLabel = (kind: string, m: WebMessages): string => {
  switch (kind) {
    case 'video':
      return m.storage_kind_video()
    case 'audio':
      return m.storage_kind_audio()
    case 'file':
      return m.storage_kind_file()
    default:
      return m.storage_kind_image()
  }
}

export const mediaStatusLabel = (status: string, m: WebMessages): string => {
  switch (status) {
    case 'uploading':
      return m.storage_status_uploading()
    case 'failed':
      return m.storage_status_failed()
    case 'deleted':
      return m.storage_status_deleted()
    default:
      return m.storage_status_ready()
  }
}

export const mediaOriginLabel = (origin: string, m: WebMessages): string => {
  switch (origin) {
    case 'task_output':
      return m.storage_origin_task_output()
    case 'external_import':
      return m.storage_origin_external_import()
    case 'system_generated':
      return m.storage_origin_system_generated()
    default:
      return m.storage_origin_user_upload()
  }
}

export const mediaPurposeLabel = (purpose: string, m: WebMessages): string => {
  switch (purpose) {
    case 'task_input':
      return m.storage_purpose_task_input()
    case 'task_output':
      return m.storage_purpose_task_output()
    case 'temporary':
      return m.storage_purpose_temporary()
    case 'preview':
      return m.storage_purpose_preview()
    case 'chat_attachment':
      return m.storage_purpose_chat_attachment()
    case 'public_library':
      return m.storage_purpose_public_library()
    case 'asset_library':
      return m.storage_purpose_asset_library()
    case 'story_asset':
      return m.storage_purpose_story_asset()
    default:
      return m.storage_purpose_workflow_slot()
  }
}

export const storageSortLabel = (sort: AdminStorageObjectSort, m: WebMessages): string => {
  switch (sort) {
    case 'created_asc':
      return m.storage_sort_created_asc()
    case 'size_desc':
      return m.storage_sort_size_desc()
    case 'size_asc':
      return m.storage_sort_size_asc()
    default:
      return m.storage_sort_created_desc()
  }
}

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/** Binary units, because that is what the quota is expressed in. */
export const formatBytes = (bytes: number, locale: MinaLocale): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return `0 ${byteUnits[0]}`
  }
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), byteUnits.length - 1)
  const value = bytes / 1024 ** exponent
  const decimals = exponent === 0 ? 0 : value < 10 ? 2 : 1
  return `${formatNumber(Math.round(value * 10 ** decimals) / 10 ** decimals, locale)} ${byteUnits[exponent]}`
}

export const gigabytes = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 100) / 100

export const bytesFromGigabytes = (value: number): number => Math.round(value * 1024 ** 3)

/**
 * The meter turns red only once the account can no longer upload; between 80%
 * and full it is a warning, because that is when an operator can still act.
 */
export const usageToneClassName = (percent: number): string => {
  if (percent >= 100) {
    return 'bg-destructive'
  }
  return percent >= 80 ? 'bg-warning' : 'bg-primary'
}

export const storageLifecycleStates: StorageLifecycleState[] = ['live', 'trashed', 'pending_purge', 'purged']

export const storageStateFilters: StorageObjectStateFilter[] = [
  'live',
  'trashed',
  'pending_purge',
  'in_bin',
  'purged',
  'all',
]

export const storageLifecycleLabel = (state: StorageLifecycleState, m: WebMessages): string => {
  switch (state) {
    case 'trashed':
      return m.storage_state_trashed()
    case 'pending_purge':
      return m.storage_state_pending_purge()
    case 'purged':
      return m.storage_state_purged()
    default:
      return m.storage_state_live()
  }
}

export const storageStateFilterLabel = (state: StorageObjectStateFilter, m: WebMessages): string => {
  if (state === 'all') return m.storage_state_filter_all()
  if (state === 'in_bin') return m.storage_state_trashed()
  return storageLifecycleLabel(state, m)
}

export const storageReferenceLabel = (surface: StorageReferenceSurface, m: WebMessages): string => {
  switch (surface) {
    case 'story_asset_image':
      return m.storage_reference_story_asset_image()
    case 'story_asset_voice':
      return m.storage_reference_story_asset_voice()
    case 'chat_attachment':
      return m.storage_reference_chat_attachment()
    case 'task_resource':
      return m.storage_reference_task_resource()
    case 'canvas_node':
      return m.storage_reference_canvas_node()
    case 'market_listing':
      return m.storage_reference_market_listing()
    case 'style_library':
      return m.storage_reference_style_library()
    case 'community':
      return m.storage_reference_community()
    case 'workspace_promotion':
      return m.storage_reference_workspace_promotion()
    default:
      return m.storage_reference_asset_library()
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Whole days left, rounded up, so "1 day left" covers every hour of the final
 * day. The deadline itself comes from the server; this only renders it.
 */
export const daysUntil = (deadlineIso: string, now = Date.now()): number =>
  Math.max(0, Math.ceil((new Date(deadlineIso).getTime() - now) / DAY_MS))

/** What the row says about how long the owner still has. */
export const storageDeadlineLabel = (object: StorageObject, m: WebMessages): string | undefined => {
  if (object.lifecycleState === 'purged') return m.storage_purged_note()
  if (object.lifecycleState === 'pending_purge') return m.storage_unrecoverable()
  if (object.lifecycleState !== 'trashed' || !object.restorableUntil) return undefined
  const days = daysUntil(object.restorableUntil)
  return days <= 1 ? m.storage_expires_today() : m.storage_days_remaining({ days })
}

/** A name a person recognises, falling back to the file's own identifiers. */
export const storageObjectLabel = (object: StorageObject): string =>
  object.displayName ?? object.storageKey.split('/').pop() ?? object.id
