import type { AdminMembershipOrder, GrowthAnalyticsQuery } from '@mina/contracts/modules/growth'
import { formatNumber, formatDateTime } from '@mina/i18n'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Progress } from '@mina/ui/components/progress'
import { Skeleton } from '@mina/ui/components/skeleton'
import { useI18n } from '../../../app/i18n-provider'
import { formatMoney } from '../../payments/domain/money'
import { useGrowthOverview } from '../hooks/use-growth-analytics'
import type { GrowthWorkspaceChange } from '../domain/growth-workspace'
import { GrowthReadError } from './growth-analytics-shared'
import { GrowthTrendChart } from './growth-trend-chart'
import { GrowthOrdersTable } from './growth-orders-table'

export function GrowthOverviewPanel({ query, onChange, onOrder, enabled }: { query: GrowthAnalyticsQuery; onChange: GrowthWorkspaceChange; onOrder(order: AdminMembershipOrder): void; enabled: boolean }) {
  const { messages: m, locale } = useI18n()
  const overview = useGrowthOverview(query, enabled)
  const data = overview.data
  const memberTiers = data?.tiers.filter(tier => tier.memberCount > 0) ?? []
  const number = (n: number) => formatNumber(n, locale)
  const metrics = data ? [
    { label: m.growth_metric_amount(), value: formatMoney(data.summary.amountMinor, data.currency, locale), hint: m.growth_metric_paid_hint() },
    { label: m.growth_metric_orders(), value: number(data.summary.paidOrderCount), hint: m.growth_metric_paid_hint() },
    { label: m.growth_metric_new_members(), value: number(data.summary.newPaidMemberCount), hint: m.growth_metric_new_hint() },
    { label: m.growth_metric_active(), value: number(data.summary.activeMemberCount), hint: m.growth_metric_active_hint() },
  ] : []
  return <div className="grid min-w-0 gap-6">
    {!enabled ? null : overview.isError ? <GrowthReadError error={overview.error} retry={() => void overview.refetch()} /> : !data ? <Skeleton className="h-32" /> : <>
      <section aria-label={m.growth_view_overview()} className="grid min-w-0 gap-4">
        <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 py-1 md:grid-cols-4 md:gap-x-0 md:divide-x md:divide-border-subtle">
          {metrics.map(({ label, value, hint }, index) => <div key={label} className={index === 0 ? 'grid min-w-0 content-start gap-3 md:pr-6' : 'grid min-w-0 content-start gap-3 md:px-6'}>
            <dt className="text-xs font-medium text-foreground-secondary"><HoverTooltip label={hint}><span tabIndex={0} className="cursor-help rounded-sm focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{label}</span></HoverTooltip></dt>
            <dd className="m-0 truncate text-3xl leading-9 font-medium tracking-tight tabular-nums" title={value}>{value}</dd>
          </div>)}
        </dl>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-border pb-4 text-xs text-muted-foreground tabular-nums">
          <span>{m.growth_pending({ count: number(data.summary.pendingOrderCount) })}</span>
          <HoverTooltip label={m.growth_rate_hint()}><span tabIndex={0} className="cursor-help rounded-sm focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{m.growth_success_rate({ rate: data.summary.paymentSuccessRate === null ? '—' : formatNumber(data.summary.paymentSuccessRate, locale, { style: 'percent', maximumFractionDigits: 1 }) })}</span></HoverTooltip>
          <Button variant="ghost" size="sm" className="h-8 px-1 text-xs font-normal text-muted-foreground hover:text-foreground" onClick={() => onChange({ view: 'members', source: 'trial', memberStatus: 'active', q: undefined, tierId: undefined })}>{m.growth_trial_count({ count: number(data.summary.trialMemberCount) })}<ArrowUpRight aria-hidden="true" /></Button>
          <Button variant="ghost" size="sm" className="h-8 px-1 text-xs font-normal text-muted-foreground hover:text-foreground" onClick={() => onChange({ view: 'members', source: undefined, memberStatus: 'expiring', q: undefined, tierId: undefined })}>{m.growth_expiring_count({ count: number(data.summary.expiringMemberCount) })}<ArrowUpRight aria-hidden="true" /></Button>
        </div>
      </section>
      <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]">
        <GrowthTrendChart data={data} />
        <div className="grid min-w-0 content-start gap-6 border-t border-border pt-5 md:grid-cols-2 md:gap-8 xl:grid-cols-1 xl:gap-6 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-6">
          <section className="grid min-w-0 content-start gap-4">
            <div className="flex items-center justify-between gap-3"><HoverTooltip label={m.growth_tier_description()}><h2 tabIndex={0} className="m-0 rounded-sm text-sm font-semibold focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{m.growth_tier_title()}</h2></HoverTooltip><span className="text-xs text-muted-foreground tabular-nums">{m.growth_count_members({ count: number(data.summary.activeMemberCount) })}</span></div>
            {!memberTiers.length ? <p className="m-0 py-4 text-xs leading-5 text-muted-foreground">{m.growth_no_members()}</p> : <div className="grid gap-4">{memberTiers.map(tier => <div key={tier.id} className="grid gap-1.5">
              <div className="flex items-center justify-between gap-3"><Button size="sm" variant="ghost" className="group min-w-0 justify-start gap-1.5 px-0 text-caption font-normal" onClick={() => onChange({ view: 'members', tierId: tier.id, memberStatus: 'active', source: undefined, q: undefined })}><span className="truncate">{tier.name}</span><ArrowUpRight aria-hidden="true" className="text-muted-foreground" /></Button><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{m.growth_count_members({ count: number(tier.memberCount) })}</span></div>
              <Progress aria-label={tier.name} value={data.summary.activeMemberCount ? tier.memberCount / data.summary.activeMemberCount * 100 : 0} className="h-1 rounded-sm [&_[data-slot=progress-indicator]]:bg-foreground-secondary" />
            </div>)}</div>}
          </section>
          <section className="grid min-w-0 content-start gap-4 md:border-l md:border-border md:pl-6 xl:border-t xl:border-l-0 xl:pt-5 xl:pl-0"><h2 className="m-0 text-sm font-semibold">{m.growth_methods_title()}</h2>
            {!data.methods.length ? <p className="m-0 py-4 text-xs leading-5 text-muted-foreground">{m.growth_no_payments()}</p> : data.methods.map(method => <div key={method.id} className="grid gap-2">
              <div className="flex items-center justify-between gap-3 text-caption"><span className="truncate">{method.name}</span><span className="shrink-0 font-medium tabular-nums">{formatMoney(method.amountMinor, data.currency, locale)}</span></div>
              <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground tabular-nums"><span>{m.growth_count_orders({ count: number(method.orderCount) })}</span><span>{formatNumber(data.summary.amountMinor ? method.amountMinor / data.summary.amountMinor : 0, locale, { style: 'percent', maximumFractionDigits: 1 })}</span></div>
            </div>)}
          </section>
        </div>
      </div>
      <p className="m-0 text-micro text-muted-foreground">{m.growth_updated({ time: formatDateTime(data.asOf, locale) })}</p>
    </>}
    <section className="grid min-w-0 gap-3 border-t border-border pt-5">
      <div className="flex items-center justify-between gap-3"><h2 className="m-0 text-sm font-semibold">{m.growth_recent_orders()}</h2><Button variant="ghost" size="sm" className="text-xs font-normal text-muted-foreground hover:text-foreground" onClick={() => onChange({ view: 'orders' })}>{m.growth_view_all()}<ArrowUpRight aria-hidden="true" /></Button></div>
      <GrowthOrdersTable query={{ limit: 8, environment: query.environment }} onOrder={onOrder} compact />
    </section>
  </div>
}
