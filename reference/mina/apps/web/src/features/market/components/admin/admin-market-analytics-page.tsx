import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { MarketAnalytics } from '@mina/contracts/modules/market'
import { formatDate, formatNumber } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'

import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@mina/ui/components/chart'
import { Skeleton } from '@mina/ui/components/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { getMarketAnalytics } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { formatCredits } from '../../domain/market-format'
import { useIsAdmin } from '../../hooks/use-market'

type Range = '7d' | '30d' | '90d'
type Metric = 'gross' | 'commission' | 'orders'
const segment = 'h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

const rangeDates = (range: Range) => {
  const to = new Date().toISOString().slice(0, 10)
  const days = range === '7d' ? 7 : range === '90d' ? 90 : 30
  return { from: new Date(Date.parse(to) - (days - 1) * 86_400_000).toISOString().slice(0, 10), to }
}

/**
 * Market analytics, read from the daily statistics: one open metric strip, the trend in the wide
 * column, the leading listings and sellers in the narrow one, and the work waiting.
 */
export function AdminMarketAnalyticsPage() {
  const { messages: m, locale } = useI18n()
  const admin = useIsAdmin()
  const [range, setRange] = useState<Range>('30d')
  const { from, to } = rangeDates(range)
  const analytics = useQuery({ queryKey: marketKeys.analytics(from, to), queryFn: () => getMarketAnalytics(from, to), enabled: admin, staleTime: 30_000 })
  const data = analytics.data
  return <AdminPageShell access="operate" title={m.admin_market_analytics_title()} description={m.admin_market_analytics_description()}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="grid gap-0.5">
        <span className="text-sm font-medium text-foreground tabular-nums">{formatDate(`${from}T00:00:00.000Z`, locale, { timeZone: 'UTC' })} – {formatDate(`${to}T00:00:00.000Z`, locale, { timeZone: 'UTC' })}</span>
        <span className="text-xs text-muted-foreground">{m.admin_market_analytics_freshness()}</span>
      </div>
      <ToggleGroup type="single" size="sm" value={range} onValueChange={value => { if (value) setRange(value as Range) }} aria-label={m.admin_market_range()} className="gap-0.5 rounded-md bg-muted p-0.5">
        <ToggleGroupItem value="7d" className={segment}>{m.growth_range_7d()}</ToggleGroupItem>
        <ToggleGroupItem value="30d" className={segment}>{m.growth_range_30d()}</ToggleGroupItem>
        <ToggleGroupItem value="90d" className={segment}>{m.growth_range_90d()}</ToggleGroupItem>
      </ToggleGroup>
    </div>
    {analytics.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(analytics.error)}</p> : null}
    {analytics.isPending ? <Skeleton className="h-72" /> : null}
    {data ? <>
      <dl className="m-0 grid grid-cols-4 gap-x-8 gap-y-5 max-md:grid-cols-2">
        <Metric label={m.admin_market_gross()} value={formatCredits(data.summary.gross, locale)} primary />
        <Metric label={m.admin_market_commission_earned()} value={formatCredits(data.summary.commission, locale)} primary />
        <Metric label={m.admin_market_orders_count()} value={formatNumber(data.summary.orders, locale)} hint={m.admin_market_free_claims({ count: data.summary.freeClaims })} primary />
        <Metric label={m.admin_market_conversion()} value={data.summary.conversion === null ? '—' : `${(data.summary.conversion * 100).toFixed(1)}%`} hint={m.admin_market_trial_accounts({ count: data.summary.trialAccounts })} primary />
      </dl>
      <dl className="m-0 grid grid-cols-4 gap-x-8 gap-y-3 border-y border-border py-4 max-md:grid-cols-2">
        <Metric label={m.admin_market_seller_income()} value={formatCredits(data.summary.sellerIncome, locale)} />
        <Metric label={m.admin_market_refunds()} value={formatCredits(data.summary.refunds, locale)} />
        <Metric label={m.admin_market_buyers()} value={formatNumber(data.summary.buyers, locale)} />
        <Metric label={m.admin_market_pending_settlement()} value={formatCredits(data.backlog.pendingSettlement, locale)} />
      </dl>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <TrendChart data={data} />
        <div className="grid content-start gap-7 lg:border-l lg:border-border lg:pl-8">
          <Ranking title={m.admin_market_top_listings()} empty={m.admin_market_no_sales()}
            rows={data.topListings.filter(row => row.orders > 0 || row.gross > 0).map(row => ({ key: row.id, label: row.title, value: row.gross, detail: m.admin_market_rank_orders({ count: row.orders }) }))} />
          <Ranking title={m.admin_market_top_sellers()} empty={m.admin_market_no_sales()}
            rows={data.topSellers.filter(row => row.orders > 0 || row.gross > 0).map(row => ({ key: row.accountId, label: row.name, value: row.gross, detail: m.admin_market_rank_orders({ count: row.orders }) }))} />
          <section className="grid gap-2">
            <h2 className="m-0 text-sm font-semibold">{m.admin_market_backlog()}</h2>
            <div className="-mx-2 grid gap-0.5">
              <BacklogLink to="/admin/market/review" label={m.admin_market_pending_reviews()} count={data.backlog.pendingReviews} />
              <BacklogLink to="/admin/market/reports" label={m.admin_market_open_reports()} count={data.backlog.openReports} />
            </div>
          </section>
        </div>
      </div>
    </> : null}
  </AdminPageShell>
}

function Metric({ label, value, hint, primary = false }: { label: string; value: string; hint?: string; primary?: boolean }) {
  return <div className="grid content-start gap-1">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className={primary ? 'm-0 text-[1.875rem] leading-9 font-medium text-foreground tabular-nums' : 'm-0 text-base font-medium text-foreground tabular-nums'}>{value}</dd>
    {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
  </div>
}

function TrendChart({ data }: { data: MarketAnalytics }) {
  const { messages: m, locale } = useI18n()
  const [metric, setMetric] = useState<Metric>('gross')
  const title = metric === 'gross' ? m.admin_market_gross() : metric === 'commission' ? m.admin_market_commission_earned() : m.admin_market_orders_count()
  const empty = data.trend.every(point => point[metric] === 0)
  return <section aria-label={m.admin_market_trend()} className="grid min-w-0 content-start gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0 text-sm font-semibold">{m.admin_market_trend()}</h2>
      <ToggleGroup type="single" size="sm" value={metric} onValueChange={value => { if (value) setMetric(value as Metric) }} className="gap-0.5 rounded-md bg-muted p-0.5" aria-label={m.admin_market_trend()}>
        <ToggleGroupItem value="gross" className={segment}>{m.admin_market_gross()}</ToggleGroupItem>
        <ToggleGroupItem value="commission" className={segment}>{m.admin_market_commission_earned()}</ToggleGroupItem>
        <ToggleGroupItem value="orders" className={segment}>{m.admin_market_orders_count()}</ToggleGroupItem>
      </ToggleGroup>
    </div>
    <div className="relative min-w-0">
      <ChartContainer className="h-80 w-full aspect-auto" config={{ value: { color: 'var(--chart-1)', label: title } }}>
        <BarChart accessibilityLayer data={data.trend} margin={{ top: 12, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
          <XAxis dataKey="day" axisLine={false} tickLine={false} minTickGap={40} tickMargin={12} tickFormatter={value => formatDate(`${value}T00:00:00.000Z`, locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })} />
          <YAxis axisLine={false} tickLine={false} width={44} allowDecimals={false} {...(empty ? { domain: [0, 1] as [number, number] } : {})} tickFormatter={value => empty ? '' : formatNumber(Number(value), locale, { notation: 'compact' })} />
          {!empty ? <ChartTooltip cursor={{ fill: 'var(--muted)' }} content={<ChartTooltipContent labelFormatter={(_, payload) => formatDate(`${payload?.[0]?.payload?.day}T00:00:00.000Z`, locale, { timeZone: 'UTC' })} />} /> : null}
          <Bar dataKey={metric} name="value" fill="var(--color-value)" fillOpacity={0.8} radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      {empty ? <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <span className="grid justify-items-center gap-1 rounded-md bg-background px-4 py-2 text-center">
          <span className="text-caption text-foreground-secondary">{m.admin_market_no_data()}</span>
          <span className="text-xs text-muted-foreground">{m.admin_market_no_data_hint()}</span>
        </span>
      </div> : null}
    </div>
  </section>
}

/** A short leaderboard: each row's share of the leader drawn as a quiet bar under its name. */
function Ranking({ title, rows, empty }: { title: string; rows: Array<{ key: string; label: string; value: number; detail: string }>; empty: string }) {
  const { locale } = useI18n()
  const top = Math.max(...rows.map(row => row.value), 0)
  return <section className="grid gap-2">
    <h2 className="m-0 text-sm font-semibold">{title}</h2>
    {!rows.length ? <p className="m-0 rounded-md bg-muted px-3 py-3 text-xs text-muted-foreground">{empty}</p> : null}
    <ol className="m-0 grid list-none gap-3 p-0">{rows.map((row, index) => <li key={row.key} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1">
      <span className="text-xs text-muted-foreground tabular-nums">{index + 1}</span>
      <span className="truncate text-caption text-foreground">{row.label}</span>
      <span className="text-caption font-medium text-foreground tabular-nums">{formatCredits(row.value, locale)}</span>
      <span aria-hidden="true" className="col-start-2 col-span-2 h-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-foreground-quaternary" style={{ width: `${top ? Math.max((row.value / top) * 100, 2) : 0}%` }} />
      </span>
      <span className="col-start-2 col-span-2 text-xs text-muted-foreground">{row.detail}</span>
    </li>)}</ol>
  </section>
}

/** A queue that needs someone, with its count; the link goes straight to the work. */
function BacklogLink({ to, label, count }: { to: '/admin/market/review' | '/admin/market/reports'; label: string; count: number }) {
  return <Link to={to} className="group flex h-9 items-center gap-2 rounded-md px-2 text-caption transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
    <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', count ? 'bg-warning' : 'bg-foreground-faint')} />
    <span className="flex-1 text-foreground">{label}</span>
    <span className={cn('tabular-nums', count ? 'font-medium text-foreground' : 'text-muted-foreground')}>{count}</span>
    <ChevronRight aria-hidden="true" className="size-4 text-foreground-quaternary transition-colors group-hover:text-foreground" />
  </Link>
}
