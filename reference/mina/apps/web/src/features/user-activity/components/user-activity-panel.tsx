import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, RotateCw } from 'lucide-react'
import { formatDate, formatDateTime, formatNumber } from '@mina/i18n'
import type { UserActivityQuery, UserActivityUserQuery } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@mina/ui/components/chart'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Skeleton } from '@mina/ui/components/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { useI18n } from '../../../app/i18n-provider'
import { DateRangePicker } from '../../../components/date-range-picker'
import { AdminSearchInput } from '../../admin/components/AdminFilterSelect'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { GrowthReadError } from '../../growth/components/growth-analytics-shared'
import { useSettledFilter } from '../../growth/hooks/use-growth-analytics'
import { useUserActivityOverview, useUserActivityUsers, useUserActivityVisitors } from '../hooks/use-user-activity'

type Range = NonNullable<UserActivityQuery['range']>
const DAY_MS = 86_400_000

export function UserActivityPanel() {
  const { locale, messages: m } = useI18n()
  const [range, setRange] = useState<Range>('30d')
  const [custom, setCustom] = useState<{ from?: Date; to?: Date }>()
  const [search, setSearch] = useState('')
  const [visitorSearch, setVisitorSearch] = useState('')
  const [sort, setSort] = useState<NonNullable<UserActivityUserQuery['sort']>>('recharge30dAmount')
  const [direction, setDirection] = useState<NonNullable<UserActivityUserQuery['direction']>>('desc')
  const [showActive, setShowActive] = useState(true)
  const [showNew, setShowNew] = useState(true)
  const [showVisitors, setShowVisitors] = useState(true)
  const settledSearch = useSettledFilter(search)
  const settledVisitorSearch = useSettledFilter(visitorSearch)
  const today = new Date().toISOString().slice(0, 10)
  const days = range === '7d' ? 7 : range === '90d' ? 90 : 30
  const from = range === 'custom'
    ? custom?.from ? dateKey(custom.from) : undefined
    : new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10)
  const to = range === 'custom' ? custom?.to ? dateKey(custom.to) : undefined : today
  const valid = Boolean(from && to && Date.parse(`${to}T00:00:00Z`) >= Date.parse(`${from}T00:00:00Z`)
    && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS < 90)
  const query: UserActivityQuery = { range, ...(range === 'custom' && from && to ? { from, to } : {}) }
  const overview = useUserActivityOverview(query, valid)
  const userQuery = useMemo(() => ({ from: from ?? today, to: to ?? today, limit: 50, sort, direction, ...(settledSearch ? { q: settledSearch } : {}) }), [direction, from, settledSearch, sort, to, today])
  const users = useUserActivityUsers(userQuery, Boolean(overview.data))
  const visitorQuery = useMemo(() => ({ date: to ?? today, limit: 50, ...(settledVisitorSearch ? { q: settledVisitorSearch } : {}) }), [settledVisitorSearch, to, today])
  const visitors = useUserActivityVisitors(visitorQuery, Boolean(overview.data))
  const data = overview.data
  const summary = data?.summary
  const dateLabel = (date: string) => formatDate(`${date}T00:00:00.000Z`, locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const refresh = () => { void overview.refetch(); void users.refetch(); void visitors.refetch() }
  const toggleSort = (key: NonNullable<UserActivityUserQuery['sort']>) => {
    if (sort === key) setDirection(current => current === 'asc' ? 'desc' : 'asc')
    else { setSort(key); setDirection('desc') }
  }
  const sortLabel = (key: NonNullable<UserActivityUserQuery['sort']>, label: string) => <Button type="button" variant="ghost" size="sm" onClick={() => toggleSort(key)} className="-mx-2 h-7 gap-1 px-2 font-medium" aria-label={`${label}, ${sort === key ? direction : 'desc'}`}>
    {label}{sort === key ? direction === 'asc' ? <ArrowUp aria-hidden="true" className="size-3.5" /> : <ArrowDown aria-hidden="true" className="size-3.5" /> : null}
  </Button>

  return <AdminPageShell access="operate" title={m.user_activity_title()} hideTitle>
    <div className="grid min-w-0 gap-6">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-4 border-b border-border pb-4">
        <h1 className="m-0 min-w-0 text-base font-semibold leading-6 tracking-normal">{m.user_activity_title()}</h1>
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          <ToggleGroup type="single" value={range} onValueChange={value => { if (value) setRange(value as Range) }} size="sm" aria-label={m.user_activity_range()} className="gap-0.5 rounded-md bg-muted p-0.5">
            {(['7d', '30d', '90d', 'custom'] as const).map(value => <ToggleGroupItem key={value} value={value} className="h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
              {value === '7d' ? m.user_activity_range_7d() : value === '30d' ? m.user_activity_range_30d() : value === '90d' ? m.user_activity_range_90d() : m.user_activity_range_custom()}
            </ToggleGroupItem>)}
          </ToggleGroup>
          {range === 'custom' ? <DateRangePicker compact locale={locale} messages={{ clearLabel: m.user_activity_date_clear(), placeholder: m.user_activity_date_placeholder() }}
            value={custom?.from ? { from: custom.from, ...(custom.to ? { to: custom.to } : {}) } : undefined}
            onChange={value => setCustom(value?.from ? { from: value.from, ...(value.to ? { to: value.to } : {}) } : undefined)} /> : null}
          <HoverTooltip label={m.user_activity_refresh()}><Button variant="ghost" size="icon" aria-label={m.user_activity_refresh()} disabled={overview.isFetching} onClick={refresh}>
            <RotateCw aria-hidden="true" className={overview.isFetching ? 'motion-safe:animate-spin' : ''} />
          </Button></HoverTooltip>
        </div>
      </header>

      {!valid ? <p role="alert" className="m-0 text-xs text-warning">{m.user_activity_range_invalid()}</p> : null}
      {overview.isError ? <GrowthReadError error={overview.error} retry={() => void overview.refetch()} /> : !data ? <Skeleton className="h-32" /> : <>
        <section aria-label={m.user_activity_overview()} className="grid min-w-0 gap-4">
          <h2 className="m-0 text-sm font-semibold">{m.user_activity_overview()}</h2>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-4 md:divide-x md:divide-border-subtle">
            <Metric label={m.user_activity_active()} value={formatNumber(summary!.activeUsers, locale)} featured />
            <Metric label={m.user_activity_new_users()} value={formatNumber(summary!.newUsers, locale)} />
            <Metric label={m.user_activity_website_visitors()} value={formatNumber(summary!.websiteVisitors, locale)} />
            <Metric label={m.user_activity_conversion()} value={summary!.visitorToUseRate === null ? '—' : formatNumber(summary!.visitorToUseRate, locale, { style: 'percent', maximumFractionDigits: 1 })} />
          </dl>
          <p className="m-0 text-xs text-muted-foreground">{m.user_activity_active_definition()}</p>
          <p className="m-0 border-b border-border pb-4 text-xs text-muted-foreground">{m.user_activity_as_of({ time: formatDateTime(data.asOf, locale) })}</p>
        </section>

        <section className="grid min-w-0 gap-4 border-b border-border pb-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="m-0 text-sm font-semibold">{m.user_activity_trend()}</h2><span className="text-xs text-muted-foreground">{dateLabel(data.from)} – {dateLabel(data.to)} · UTC</span></div>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
            <button type="button" className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-pressed={showActive} onClick={() => setShowActive(value => !value)}><span aria-hidden="true" className="size-2 rounded-full bg-chart-2" />{m.user_activity_active()}</button>
            <button type="button" className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-pressed={showNew} onClick={() => setShowNew(value => !value)}><span aria-hidden="true" className="size-2 rounded-full bg-chart-1" />{m.user_activity_new_users()}</button>
            <button type="button" className="inline-flex cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-pressed={showVisitors} onClick={() => setShowVisitors(value => !value)}><span aria-hidden="true" className="size-2 rounded-full bg-chart-3" />{m.user_activity_website_visitors()}</button>
          </div>
          <ChartContainer className="h-64 w-full aspect-auto sm:h-72" config={{ newUsers: { color: 'var(--chart-1)', label: m.user_activity_new_users() }, activeUsers: { color: 'var(--chart-2)', label: m.user_activity_active() }, websiteVisitors: { color: 'var(--chart-3)', label: m.user_activity_website_visitors() } }}>
            <LineChart accessibilityLayer data={data.trend} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border-subtle)" />
              <XAxis dataKey="date" axisLine={false} tickLine={false} minTickGap={36} tickMargin={10} tickFormatter={dateLabel} />
              <YAxis axisLine={false} tickLine={false} width={40} allowDecimals={false} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload) => payload?.[0]?.payload?.date ? dateLabel(String(payload[0].payload.date)) : ''} />} />
              {showNew ? <Line dataKey="newUsers" type="monotone" stroke="var(--color-newUsers)" strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} /> : null}
              {showActive ? <Line dataKey="activeUsers" type="monotone" stroke="var(--color-activeUsers)" strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} /> : null}
              {showVisitors ? <Line dataKey="websiteVisitors" type="monotone" stroke="var(--color-websiteVisitors)" strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} /> : null}
            </LineChart>
          </ChartContainer>
        </section>

        <section className="grid min-w-0 gap-4 border-b border-border pb-6">
          <h2 className="m-0 text-sm font-semibold">{m.user_activity_usage()}</h2>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
            <Metric label={m.user_activity_image_tasks()} value={formatNumber(summary!.imageTasks, locale)} compact />
            <Metric label={m.user_activity_video_tasks()} value={formatNumber(summary!.videoTasks, locale)} compact />
            <Metric label={m.user_activity_succeeded_tasks()} value={formatNumber(summary!.succeededTasks, locale)} compact />
            <Metric label={m.user_activity_task_success_rate()} value={summary!.taskSuccessRate === null ? '—' : formatNumber(summary!.taskSuccessRate, locale, { style: 'percent', maximumFractionDigits: 1 })} compact />
            <Metric label={m.user_activity_ai_calls()} value={formatNumber(summary!.aiCalls, locale)} compact />
          </dl>
        </section>

        <section className="grid min-w-0 gap-4 border-b border-border pb-6">
          <h2 className="m-0 text-sm font-semibold">{m.user_activity_recharge()}</h2>
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3">
            <Metric label={m.user_activity_recharge_amount()} value={formatNumber(summary!.rechargeAmount, locale, { style: 'currency', currency: summary!.rechargeCurrency, maximumFractionDigits: 2 })} compact />
            <Metric label={m.user_activity_recharge_users()} value={formatNumber(summary!.rechargeUsers, locale)} compact />
          </dl>
        </section>

        <section className="grid min-w-0 gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid gap-1"><h2 className="m-0 text-sm font-semibold">{m.user_activity_users()}</h2><p className="m-0 text-xs text-muted-foreground">{m.user_activity_users_hint()}</p></div>
            <AdminSearchInput value={search} onChange={setSearch} placeholder={m.user_activity_search()} clearLabel={m.user_activity_search_clear()} className="max-w-sm" />
          </div>
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent">
              <TableHead>{m.user_activity_user()}</TableHead><TableHead>{sortLabel('lastActiveAt', m.user_activity_last_active())}</TableHead>
              <TableHead className="text-right">{sortLabel('activeDays', m.user_activity_active_days())}</TableHead>
              <TableHead className="text-right">{sortLabel('imageTasks', m.user_activity_image_tasks())}</TableHead><TableHead className="text-right">{sortLabel('videoTasks', m.user_activity_video_tasks())}</TableHead>
              <TableHead className="text-right">{sortLabel('aiCalls', m.user_activity_ai_calls())}</TableHead><TableHead className="text-right">{sortLabel('recharge30dAmount', m.user_activity_recent_recharge())}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {users.data?.pages.flatMap(page => page.items).map(user => <TableRow key={user.id}>
                <TableCell><div className="grid min-w-32 gap-0.5"><span className="max-w-56 truncate font-medium" title={user.name}>{user.name}</span><span className="max-w-56 truncate text-xs text-muted-foreground">{user.email ?? user.phone ?? user.id}</span></div></TableCell>
                <TableCell className="text-muted-foreground">{user.lastActiveAt ? formatDateTime(user.lastActiveAt, locale) : '—'}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(user.activeDays, locale)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(user.imageTasks, locale)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(user.videoTasks, locale)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(user.aiCalls, locale)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatNumber(user.recharge30dAmount, locale, { style: 'currency', currency: 'CNY', maximumFractionDigits: 2 })}</TableCell>
              </TableRow>)}
              {!users.isLoading && !users.data?.pages.some(page => page.items.length) ? <TableRow><TableCell colSpan={7} className="h-24 text-center text-muted-foreground">{m.user_activity_empty()}</TableCell></TableRow> : null}
              {users.isLoading ? <TableRow><TableCell colSpan={7}><Skeleton className="h-8" /></TableCell></TableRow> : null}
            </TableBody>
          </Table>
          {users.isError ? <GrowthReadError error={users.error} retry={() => void users.refetch()} /> : null}
          {users.hasNextPage ? <div className="flex justify-center"><Button variant="outline" size="sm" disabled={users.isFetchingNextPage} onClick={() => void users.fetchNextPage()}>{users.isFetchingNextPage ? m.user_activity_loading_more() : m.user_activity_load_more()}</Button></div> : null}
        </section>

        <section className="grid min-w-0 gap-4 border-t border-border pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid gap-1"><h2 className="m-0 text-sm font-semibold">{m.user_activity_daily_visitors()}</h2><p className="m-0 text-xs text-muted-foreground">{m.user_activity_visitors_for_date({ date: to ?? today })}</p></div>
            <AdminSearchInput value={visitorSearch} onChange={setVisitorSearch} placeholder={m.user_activity_search()} clearLabel={m.user_activity_search_clear()} className="max-w-sm" />
          </div>
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent"><TableHead>{m.user_activity_user()}</TableHead><TableHead>{m.user_activity_first_visited()}</TableHead></TableRow></TableHeader>
            <TableBody>
              {visitors.data?.pages.flatMap(page => page.items).map(visitor => <TableRow key={visitor.id}>
                <TableCell><div className="grid min-w-32 gap-0.5"><span className="max-w-56 truncate font-medium" title={visitor.name}>{visitor.name}</span><span className="max-w-56 truncate text-xs text-muted-foreground">{visitor.email ?? visitor.phone ?? visitor.id}</span></div></TableCell>
                <TableCell className="text-muted-foreground">{formatDateTime(visitor.firstVisitedAt, locale)}</TableCell>
              </TableRow>)}
              {!visitors.isLoading && !visitors.data?.pages.some(page => page.items.length) ? <TableRow><TableCell colSpan={2} className="h-20 text-center text-muted-foreground">{m.user_activity_visitors_empty()}</TableCell></TableRow> : null}
              {visitors.isLoading ? <TableRow><TableCell colSpan={2}><Skeleton className="h-8" /></TableCell></TableRow> : null}
            </TableBody>
          </Table>
          {visitors.isError ? <GrowthReadError error={visitors.error} retry={() => void visitors.refetch()} /> : null}
          {visitors.hasNextPage ? <div className="flex justify-center"><Button variant="outline" size="sm" disabled={visitors.isFetchingNextPage} onClick={() => void visitors.fetchNextPage()}>{visitors.isFetchingNextPage ? m.user_activity_loading_more() : m.user_activity_load_more()}</Button></div> : null}
        </section>
      </>}
    </div>
  </AdminPageShell>
}

function Metric({ label, value, compact = false, featured = false }: { label: string; value: string; compact?: boolean; featured?: boolean }) {
  return <div className="grid min-w-0 content-start gap-2 py-1 md:px-5 first:md:pl-0">
    <dt className="truncate text-xs font-medium text-foreground-secondary">{label}</dt>
    <dd className={compact ? 'm-0 truncate text-2xl leading-8 font-medium tabular-nums' : featured ? 'm-0 truncate text-4xl leading-10 font-semibold tabular-nums' : 'm-0 truncate text-3xl leading-9 font-medium tabular-nums'} title={value}>{value}</dd>
  </div>
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
