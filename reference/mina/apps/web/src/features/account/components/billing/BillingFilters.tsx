import type { DateRange } from 'react-day-picker'
import type { BillingModelSpend } from '@mina/contracts/modules/billing'
import type { MinaLocale } from '@mina/i18n'

import { cn } from '@mina/ui/lib/utils'

import { DateRangePicker } from '../../../../components/date-range-picker'

import { ModelChoicePicker } from '../../../../components/settings/model-choice-picker'
import { AdminFilterBar } from '../../../admin/components/AdminFilterBar'
import { AdminFilterSelect } from '../../../admin/components/AdminFilterSelect'
import type { WebMessages } from '../../../../lib/i18n-messages'
import {
  allFilterValue,
  billingModelChoices,
  billingProviderChoices,
  billingMetrics,
  billingMetricLabel,
  sourceTypeLabel,
  sourceTypes,
  taskKindLabel,
  taskKinds,
  transactionTypeLabel,
  transactionTypes,
  type BillingFilterKey,
  type BillingFilterState,
} from './billing-domain'

interface BillingFiltersProps {
  dateRange: DateRange | undefined
  filters: BillingFilterState
  locale: MinaLocale
  m: WebMessages
  /** The models that spent recently; the provider and model filters pick from them. */
  models: readonly BillingModelSpend[]
  nameOf(model: string): string
  onDateRangeChange(value: DateRange | undefined): void
  onReset(): void
  onUpdate(key: BillingFilterKey, value: string): void
}

export function BillingFilters({
  dateRange,
  filters,
  locale,
  m,
  models,
  nameOf,
  onDateRangeChange,
  onReset,
  onUpdate,
}: BillingFiltersProps) {
  const folded = [filters.billingMetric, filters.provider, filters.model, dateRange?.from ? 'date' : ''].filter(Boolean).length
  const active = folded > 0 || Boolean(filters.type || filters.sourceType || filters.taskKind)
  return (
    <AdminFilterBar active={active} onReset={onReset} resetLabel={m.account_billing_filter_reset()}
      moreLabel={m.admin_filters_more()} moreActive={folded}
      more={<>
        <AdminFilterSelect
          allLabel={m.account_billing_filter_all()}
          label={m.account_billing_filter_metric()}
          onChange={(value) => onUpdate('billingMetric', value === allFilterValue ? '' : value)}
          options={billingMetrics.map((value) => ({ label: billingMetricLabel(value, m), value }))}
          value={filters.billingMetric}
        />
        <AdminFilterSelect
          allLabel={m.account_billing_filter_all()}
          label={m.account_billing_filter_provider()}
          onChange={(value) => onUpdate('provider', value === allFilterValue ? '' : value)}
          options={billingProviderChoices(models, filters.provider).map((value) => ({ label: value, value }))}
          value={filters.provider}
        />
        <ModelChoicePicker
          allowCustom
          className="w-auto"
          emptyLabel={m.account_billing_filter_model_all()}
          footer={m.account_billing_filter_model_footer()}
          label={m.account_billing_filter_model()}
          onChange={([value]) => onUpdate('model', value ?? '')}
          options={billingModelChoices(models, filters.provider, nameOf, m)}
          triggerClassName={cn('h-8 w-auto max-w-56 justify-start gap-1.5 rounded-md border-transparent px-2.5 text-xs [&_svg]:size-3.5',
            filters.model ? 'bg-accent text-foreground' : 'text-foreground-secondary')}
          value={filters.model ? [filters.model] : []}
        />
        <DateRangePicker
          compact
          locale={locale}
          messages={{
            clearLabel: m.account_billing_date_range_clear(),
            placeholder: m.account_billing_date_range_placeholder(),
          }}
          onChange={onDateRangeChange}
          value={dateRange}
        />
      </>}>
      <AdminFilterSelect
        allLabel={m.account_billing_filter_all()}
        label={m.account_billing_filter_type()}
        onChange={(value) => onUpdate('type', value === allFilterValue ? '' : value)}
        options={transactionTypes.map((value) => ({ label: transactionTypeLabel(value, m), value }))}
        value={filters.type}
      />
      <AdminFilterSelect
        allLabel={m.account_billing_filter_all()}
        label={m.account_billing_filter_source()}
        onChange={(value) => onUpdate('sourceType', value === allFilterValue ? '' : value)}
        options={sourceTypes.map((value) => ({ label: sourceTypeLabel(value, m), value }))}
        value={filters.sourceType}
      />
      <AdminFilterSelect
        allLabel={m.account_billing_filter_all()}
        label={m.account_billing_filter_task_kind()}
        onChange={(value) => onUpdate('taskKind', value === allFilterValue ? '' : value)}
        options={taskKinds.map((value) => ({ label: taskKindLabel(value, m), value }))}
        value={filters.taskKind}
      />
    </AdminFilterBar>
  )
}
