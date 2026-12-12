import type { DateRange } from 'react-day-picker'
import type { MinaLocale } from '@mina/i18n'
import { X } from 'lucide-react'

import { Button } from '@mina/ui/components/button'

import { DateRangePicker } from '../../../components/date-range-picker'
import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminFilterBar, AdminFilterInput } from './AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from './AdminFilterSelect'
import {
  credentialSourceLabel,
  credentialSources,
  taskKindLabel,
  taskKinds,
  taskModeLabel,
  taskModes,
  taskSortLabel,
  taskSorts,
  taskStatusLabel,
  taskStatuses,
  emptyAdminTaskFilters,
  type AdminTaskFilterKey,
  type AdminTaskFilterState,
} from '../domain/admin-task-domain'

interface AdminTaskFiltersProps {
  dateRange: DateRange | undefined
  filters: AdminTaskFilterState
  locale: MinaLocale
  m: WebMessages
  /** Present while an owner facet is pinned, so it can be lifted in one click. */
  ownerLabel?: string | undefined
  onClearOwner(): void
  onDateRangeChange(value: DateRange | undefined): void
  onReset(): void
  onUpdate(key: AdminTaskFilterKey, value: string): void
}

export function AdminTaskFilters({
  dateRange,
  filters,
  locale,
  m,
  onClearOwner,
  onDateRangeChange,
  onReset,
  onUpdate,
  ownerLabel,
}: AdminTaskFiltersProps) {
  const folded = [filters.provider, filters.model, filters.costMin, filters.costMax, dateRange?.from ? 'date' : ''].filter(Boolean).length
  const active = folded > 0 || Boolean(ownerLabel) || (['search', 'kind', 'status', 'mode', 'credentialSource'] as const).some(key => Boolean(filters[key]))
    || filters.sort !== emptyAdminTaskFilters.sort
  return (
    <AdminFilterBar active={active} onReset={onReset} resetLabel={m.admin_tasks_filter_reset()}
      moreLabel={m.admin_filters_more()} moreActive={folded}
      search={<AdminSearchInput clearLabel={m.admin_tasks_filter_reset()} onChange={(value) => onUpdate('search', value)}
        placeholder={m.admin_tasks_search_placeholder()} value={filters.search} />}
      more={<>
        <AdminFilterInput label={m.admin_tasks_filter_provider()} onChange={(value) => onUpdate('provider', value)} placeholder="volcengine" value={filters.provider} />
        <AdminFilterInput label={m.admin_tasks_filter_model()} onChange={(value) => onUpdate('model', value)} placeholder="seedance" value={filters.model} />
        <AdminFilterInput className="w-36" label={m.admin_tasks_filter_cost_min()} numeric onChange={(value) => onUpdate('costMin', value)} placeholder="0" value={filters.costMin} />
        <AdminFilterInput className="w-36" label={m.admin_tasks_filter_cost_max()} numeric onChange={(value) => onUpdate('costMax', value)} placeholder="0" value={filters.costMax} />
        <div className="w-64">
          <DateRangePicker
            locale={locale}
            messages={{
              clearLabel: m.admin_tasks_date_range_clear(),
              placeholder: m.admin_tasks_date_range_placeholder(),
            }}
            onChange={onDateRangeChange}
            value={dateRange}
          />
        </div>
      </>}>
      <AdminFilterSelect
        allLabel={m.admin_tasks_filter_all()}
        label={m.admin_tasks_filter_kind()}
        onChange={(value) => onUpdate('kind', value)}
        options={taskKinds.map((value) => ({ label: taskKindLabel(value, m), value }))}
        value={filters.kind}
      />
      <AdminFilterSelect
        allLabel={m.admin_tasks_filter_all()}
        label={m.admin_tasks_filter_status()}
        onChange={(value) => onUpdate('status', value)}
        options={taskStatuses.map((value) => ({ label: taskStatusLabel(value, m), value }))}
        value={filters.status}
      />
      <AdminFilterSelect
        allLabel={m.admin_tasks_filter_all()}
        label={m.admin_tasks_filter_mode()}
        onChange={(value) => onUpdate('mode', value)}
        options={taskModes.map((value) => ({ label: taskModeLabel(value, m), value }))}
        value={filters.mode}
      />
      <AdminFilterSelect
        allLabel={m.admin_tasks_filter_all()}
        label={m.admin_tasks_filter_credential_source()}
        onChange={(value) => onUpdate('credentialSource', value)}
        options={credentialSources.map((value) => ({ label: credentialSourceLabel(value, m), value }))}
        value={filters.credentialSource}
      />
      <AdminFilterSelect
        label={m.admin_tasks_filter_sort()}
        onChange={(value) => onUpdate('sort', value)}
        options={taskSorts.map((value) => ({ label: taskSortLabel(value, m), value }))}
        value={filters.sort}
      />
      {ownerLabel ? (
        <span className="flex h-8 items-center gap-1 rounded-md bg-accent pr-1 pl-2.5 text-xs text-foreground">
          <span className="text-muted-foreground">{m.admin_tasks_filter_owner()}</span>
          <span className="max-w-48 truncate">{ownerLabel}</span>
          <Button aria-label={m.admin_tasks_filter_owner_clear()} onClick={onClearOwner} size="icon-xs" type="button" variant="ghost"><X aria-hidden="true" /></Button>
        </span>
      ) : null}
    </AdminFilterBar>
  )
}
