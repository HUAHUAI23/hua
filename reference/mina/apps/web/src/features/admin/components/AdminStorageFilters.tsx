import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminFilterBar, AdminFilterInput } from './AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from './AdminFilterSelect'
import {
  emptyAdminStorageFilters,
  mediaKindLabel,
  mediaKinds,
  mediaOriginLabel,
  mediaOrigins,
  mediaPurposeLabel,
  mediaPurposes,
  mediaStatusLabel,
  mediaStatuses,
  storageObjectSorts,
  storageSortLabel,
  storageStateFilterLabel,
  storageStateFilters,
  type AdminStorageFilterKey,
  type AdminStorageFilterState,
} from '../../storage/domain/storage-domain'

interface AdminStorageFiltersProps {
  filters: AdminStorageFilterState
  m: WebMessages
  onReset(): void
  onUpdate<K extends AdminStorageFilterKey>(key: K, value: AdminStorageFilterState[K]): void
}

export function AdminStorageFilters({ filters, m, onReset, onUpdate }: AdminStorageFiltersProps) {
  const active = (Object.keys(emptyAdminStorageFilters) as AdminStorageFilterKey[]).some(key => filters[key] !== emptyAdminStorageFilters[key])
  return (
    <AdminFilterBar active={active} onReset={onReset} resetLabel={m.storage_filter_reset()}
      moreLabel={m.admin_filters_more()} moreActive={filters.minBytes ? 1 : 0}
      search={<AdminSearchInput clearLabel={m.storage_filter_reset()} onChange={(value) => onUpdate('search', value)}
        placeholder={m.storage_search_placeholder()} value={filters.search} />}
      more={<AdminFilterInput className="w-52" label={m.storage_filter_min_bytes()} numeric onChange={(value) => onUpdate('minBytes', value)} placeholder="0" value={filters.minBytes} />}>
      <AdminFilterSelect
        allLabel={m.storage_filter_all()}
        label={m.storage_filter_kind()}
        onChange={(value) => onUpdate('kind', value)}
        options={mediaKinds.map((value) => ({ label: mediaKindLabel(value, m), value }))}
        value={filters.kind}
      />
      <AdminFilterSelect
        label={m.storage_filter_state()}
        onChange={(value) => onUpdate('state', value as AdminStorageFilterState['state'])}
        options={storageStateFilters.map((value) => ({ label: storageStateFilterLabel(value, m), value }))}
        value={filters.state}
      />
      <AdminFilterSelect
        allLabel={m.storage_filter_all()}
        label={m.storage_filter_status()}
        onChange={(value) => onUpdate('status', value)}
        options={mediaStatuses.map((value) => ({ label: mediaStatusLabel(value, m), value }))}
        value={filters.status}
      />
      <AdminFilterSelect
        allLabel={m.storage_filter_all()}
        label={m.storage_filter_origin()}
        onChange={(value) => onUpdate('origin', value)}
        options={mediaOrigins.map((value) => ({ label: mediaOriginLabel(value, m), value }))}
        value={filters.origin}
      />
      <AdminFilterSelect
        allLabel={m.storage_filter_all()}
        label={m.storage_filter_purpose()}
        onChange={(value) => onUpdate('purpose', value)}
        options={mediaPurposes.map((value) => ({ label: mediaPurposeLabel(value, m), value }))}
        value={filters.purpose}
      />
      <AdminFilterSelect
        label={m.storage_filter_sort()}
        onChange={(value) => onUpdate('sort', value as AdminStorageFilterState['sort'])}
        options={storageObjectSorts.map((value) => ({ label: storageSortLabel(value, m), value }))}
        value={filters.sort}
      />
    </AdminFilterBar>
  )
}
