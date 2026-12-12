import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AdminMembershipOrder, GrowthAnalyticsQuery } from '@mina/contracts/modules/growth'
import { GrowthAnalyticsQuerySchema } from '@mina/contracts/modules/growth'
import { RotateCw } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@mina/ui/components/tabs'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { useI18n } from '../../../app/i18n-provider'
import { DateRangePicker } from '../../../components/date-range-picker'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { AdminFilterBar } from '../../admin/components/AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from '../../admin/components/AdminFilterSelect'
import type { GrowthWorkspaceSearch, GrowthWorkspaceChange } from '../domain/growth-workspace'
import { orderStatusLabel } from '../domain/membership-format'
import { useSettledFilter } from '../hooks/use-growth-analytics'
import { growthKeys } from '../api/growth-keys'
import { GrowthOverviewPanel } from './growth-overview-panel'
import { GrowthOrdersTable } from './growth-orders-table'
import { GrowthMembersTable } from './growth-members-table'
import { OrderSheet } from './growth-order-sheet'

export function AdminOrdersPanel({ search, onChange }: { search: GrowthWorkspaceSearch; onChange: GrowthWorkspaceChange }) {
  const { messages: m, locale } = useI18n()
  const client = useQueryClient()
  const [selected, setSelected] = useState<AdminMembershipOrder>()
  const [refreshing, setRefreshing] = useState(false)
  const q = useSettledFilter(search.q?.trim() ?? '')
  const query: GrowthAnalyticsQuery = { range: search.range, environment: search.environment, ...(search.from ? { from: search.from } : {}), ...(search.to ? { to: search.to } : {}) }
  const valid = GrowthAnalyticsQuerySchema.safeParse(query).success
  const today = new Date().toISOString().slice(0, 10)
  const to = search.range === 'custom' ? search.to : today
  const days = search.range === '7d' ? 7 : search.range === '90d' ? 90 : 30
  const from = search.range === 'custom' ? search.from : new Date(Date.parse(today) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  const ranges = { '7d': m.growth_range_7d(), '30d': m.growth_range_30d(), '90d': m.growth_range_90d(), custom: m.growth_range_custom() }
  const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const refresh = async () => {
    setRefreshing(true)
    try { await Promise.all([growthKeys.analytics(), growthKeys.adminOrders(), growthKeys.members()].map(queryKey => client.invalidateQueries({ queryKey }))) }
    finally { setRefreshing(false) }
  }
  return <AdminPageShell access="operate" title={m.growth_workspace_title()} description={m.growth_workspace_description()}>
    <Tabs value={search.view} onValueChange={view => { setSelected(undefined); onChange({ view: view as GrowthWorkspaceSearch['view'], q: undefined, userId: undefined }) }} className="min-w-0 gap-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border pb-3">
        <TabsList variant="line" aria-label={m.growth_workspace_title()} className="gap-1 p-0">
          <TabsTrigger value="overview" className="h-8 px-3 text-caption font-medium">{m.growth_view_overview()}</TabsTrigger>
          <TabsTrigger value="orders" className="h-8 px-3 text-caption font-medium">{m.growth_view_orders()}</TabsTrigger>
          <TabsTrigger value="members" className="h-8 px-3 text-caption font-medium">{m.growth_view_members()}</TabsTrigger>
        </TabsList>
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {search.view !== 'members' ? <>
            <ToggleGroup type="single" value={search.range} onValueChange={v => { if (v) onChange({ range: v as GrowthWorkspaceSearch['range'] }) }} aria-label={m.growth_range_label()} size="sm" className="gap-0.5 rounded-md bg-muted p-0.5">
              {Object.entries(ranges).map(([value, label]) => <ToggleGroupItem key={value} value={value} className="h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{label}</ToggleGroupItem>)}
            </ToggleGroup>
            {search.range === 'custom' ? <DateRangePicker compact locale={locale} messages={{ clearLabel: m.membership_orders_reset(), placeholder: m.growth_custom_date() }} value={search.from ? { from: new Date(`${search.from}T00:00:00`), ...(search.to ? { to: new Date(`${search.to}T00:00:00`) } : {}) } : undefined}
              onChange={dates => onChange({ from: dates?.from ? dateKey(dates.from) : undefined, to: dates?.to ? dateKey(dates.to) : undefined })} /> : null}
            <AdminFilterSelect label={m.growth_environment()} value={search.environment} options={[{ value: 'production', label: m.growth_production() }, { value: 'sandbox', label: m.growth_sandbox() }]} onChange={environment => onChange({ environment: environment as GrowthWorkspaceSearch['environment'] })} />
          </> : null}
          <HoverTooltip label={m.growth_refresh()}>
            <Button variant="ghost" size="icon" aria-label={m.growth_refresh()} disabled={refreshing} className="text-muted-foreground hover:text-foreground" onClick={() => void refresh()}><RotateCw aria-hidden="true" className={refreshing ? 'motion-safe:animate-spin' : ''} /></Button>
          </HoverTooltip>
        </div>
      </div>
      {search.view !== 'members' && !valid ? <p role="alert" className="m-0 text-xs text-warning">{m.growth_range_invalid()}</p> : null}
      <TabsContent value="overview" className="min-w-0"><GrowthOverviewPanel query={query} enabled={valid} onChange={onChange} onOrder={setSelected} /></TabsContent>
      <TabsContent value="orders" className="grid min-w-0 gap-3">
        <p className="m-0 text-xs text-muted-foreground">{m.growth_orders_dates()}</p>
        {search.userId ? <div className="flex items-center gap-2 text-xs text-muted-foreground">{m.growth_order_user_filter()}<Button size="sm" variant="ghost" onClick={() => onChange({ userId: undefined })}>{m.membership_orders_reset()}</Button></div> : null}
        <AdminFilterBar active={search.orderStatus !== 'all' || Boolean(search.q)} resetLabel={m.membership_orders_reset()} onReset={() => onChange({ orderStatus: 'all', q: undefined })}
          search={<AdminSearchInput value={search.q ?? ''} onChange={q => onChange({ q: q.slice(0, 64) || undefined })} placeholder={m.membership_orders_admin_search()} clearLabel={m.membership_orders_search_clear()} />}>
          <AdminFilterSelect label={m.membership_orders_admin_status()} allLabel={m.membership_orders_admin_all()} value={search.orderStatus === 'all' ? '' : search.orderStatus} options={(['pending', 'paid', 'cancelled', 'expired'] as const).map(value => ({ value, label: orderStatusLabel(value, m) }))} onChange={v => onChange({ orderStatus: ['pending', 'paid', 'cancelled', 'expired'].includes(v) ? v as GrowthWorkspaceSearch['orderStatus'] : 'all' })} />
        </AdminFilterBar>
        {valid ? <GrowthOrdersTable query={{ limit: 30, environment: search.environment, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(q ? { q: q.slice(0, 64) } : {}), ...(search.userId ? { userId: search.userId } : {}), ...(search.orderStatus !== 'all' ? { status: search.orderStatus } : {}) }} onOrder={setSelected} /> : null}
      </TabsContent>
      <TabsContent value="members" className="min-w-0"><GrowthMembersTable search={search} onChange={onChange} /></TabsContent>
    </Tabs>
    <OrderSheet order={selected} onClose={() => setSelected(undefined)} onChanged={next => setSelected(current => current?.id === next.id ? next : current)} />
  </AdminPageShell>
}
