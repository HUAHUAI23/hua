import type { ReactNode } from 'react'

import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminFilterBar } from './AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from './AdminFilterSelect'
import {
  emptyAdminPricingFilters,
  pricingKindLabel,
  pricingKinds,
  pricingMetricLabel,
  pricingMetrics,
  pricingSortLabel,
  pricingSorts,
  pricingStateLabel,
  pricingStates,
  type AdminPricingFilterKey,
  type AdminPricingFilterState,
} from '../domain/admin-pricing-domain'

interface AdminPricingFiltersProps {
  actions?: ReactNode
  filters: AdminPricingFilterState
  m: WebMessages
  onReset(): void
  onUpdate(key: AdminPricingFilterKey, value: string): void
  providers: readonly string[]
}

export function AdminPricingFilters({
  actions,
  filters,
  m,
  onReset,
  onUpdate,
  providers,
}: AdminPricingFiltersProps) {
  const active = (Object.keys(emptyAdminPricingFilters) as AdminPricingFilterKey[]).some(key => filters[key] !== emptyAdminPricingFilters[key])
  return (
    <AdminFilterBar active={active} onReset={onReset} resetLabel={m.admin_pricing_filter_reset()} {...(actions ? { actions } : {})}
      search={<AdminSearchInput clearLabel={m.admin_pricing_filter_reset()} onChange={(value) => onUpdate('search', value)}
        placeholder={m.admin_pricing_search_placeholder()} value={filters.search} />}>
        <AdminFilterSelect
          allLabel={m.admin_pricing_filter_all()}
          label={m.admin_pricing_filter_kind()}
          onChange={(value) => onUpdate('taskKind', value)}
          options={pricingKinds.map((value) => ({ label: pricingKindLabel(value, m), value }))}
          value={filters.taskKind}
        />
        <AdminFilterSelect
          allLabel={m.admin_pricing_filter_all()}
          label={m.admin_pricing_filter_provider()}
          onChange={(value) => onUpdate('provider', value)}
          options={providers.map((value) => ({ label: value, value }))}
          value={filters.provider}
        />
        <AdminFilterSelect
          allLabel={m.admin_pricing_filter_all()}
          label={m.admin_pricing_filter_metric()}
          onChange={(value) => onUpdate('billingMetric', value)}
          options={pricingMetrics.map((value) => ({ label: pricingMetricLabel(value, m), value }))}
          value={filters.billingMetric}
        />
        <AdminFilterSelect
          allLabel={m.admin_pricing_filter_all()}
          label={m.admin_pricing_filter_state()}
          onChange={(value) => onUpdate('state', value)}
          options={pricingStates.map((value) => ({ label: pricingStateLabel(value, m), value }))}
          value={filters.state}
        />
        <AdminFilterSelect
          label={m.admin_pricing_filter_sort()}
          onChange={(value) => onUpdate('sort', value)}
          options={pricingSorts.map((value) => ({ label: pricingSortLabel(value, m), value }))}
          value={filters.sort}
        />
    </AdminFilterBar>
  )
}
