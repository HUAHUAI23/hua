import type { ReactNode } from 'react'
import { useMemo } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from 'recharts'
import type { BillingTrendRange, BillingTrendResponse } from '@mina/contracts/modules/billing'
import { formatDate, formatNumber, type MinaLocale } from '@mina/i18n'

import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@mina/ui/components/chart'
import { Skeleton } from '@mina/ui/components/skeleton'

import type { WebMessages } from '../../../../lib/i18n-messages'
import { billingTrendRangeLabel, formatSignedAmount } from './billing-domain'

const chartConfig = {
  spent: {
    color: 'var(--chart-1)',
  },
  toppedUp: {
    color: 'var(--chart-2)',
  },
} satisfies ChartConfig

interface BillingOverviewStripProps {
  balance: number | undefined
  /** The account's own ledger offers buying credits beside the balance. */
  balanceAction?: ReactNode
  isBalanceLoading: boolean
  locale: MinaLocale
  m: WebMessages
  status: string | undefined
}

/**
 * The page opens on the one number that matters, on a quiet tonal panel: the balance — its whole part
 * in full ink, the fraction and the unit a step quieter — what credits are for, and the way to add
 * more beside it, all in one block so the action reads as belonging to the number.
 */
export function BillingOverviewStrip({ balance, balanceAction, isBalanceLoading, locale, m, status }: BillingOverviewStripProps) {
  const [whole, fraction] = splitFraction(formatNumber(balance ?? 0, locale))
  return (
    <section aria-label={m.account_billing_credit_label()} className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 rounded-md bg-surface-container-low px-6 py-5 max-md:px-4">
      <div className="grid min-w-0 gap-1.5">
        <span className="text-xs text-muted-foreground">{m.account_billing_credit_label()}</span>
        {isBalanceLoading ? <Skeleton className="h-9 w-44 rounded-md" /> : <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-[1.875rem] leading-9 font-medium tracking-tight text-foreground">{whole}{fraction ? <span className="text-xl text-foreground-quaternary">{fraction}</span> : null}</span>
            <span className="text-sm text-muted-foreground">{m.market_credits_unit()}</span>
          </span>
          {status && status !== m.account_billing_status_active() ? <span className="text-xs text-warning">{status}</span> : null}
        </span>}
        <span className="text-xs leading-5 text-muted-foreground">{m.account_billing_credit_hint()}</span>
      </div>
      {balanceAction ? <div className="flex shrink-0 items-center gap-2">{balanceAction}</div> : null}
    </section>
  )
}

/**
 * The range's movement: the totals double as the chart's legend — each figure carries its series'
 * colour — and the range control above them drives the totals, the plot and the model list alike.
 */
export function BillingTrendChart({ isTrendError, isTrendLoading, locale, m, onRangeChange, range, trend }: {
  isTrendError: boolean
  isTrendLoading: boolean
  locale: MinaLocale
  m: WebMessages
  onRangeChange(range: BillingTrendRange): void
  range: BillingTrendRange
  trend: BillingTrendResponse | undefined
}) {
  const chartItems = useMemo(() => (trend?.items ?? []).map((item) => ({ ...item, label: formatTrendDate(item.date, locale) })), [locale, trend?.items])
  const netSpend = (trend?.summary.spent ?? 0) - (trend?.summary.toppedUp ?? 0)
  return (
    <section aria-labelledby="billing-trend-title" className="grid min-w-0 content-start gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h3 id="billing-trend-title" className="m-0 text-sm font-semibold text-foreground" title={m.account_billing_trend_description()}>{m.account_billing_trend_title()}</h3>
        <BillingTrendRangeControl m={m} onChange={onRangeChange} value={range} />
      </div>
      <dl className="m-0 grid grid-cols-3 gap-6 max-sm:grid-cols-1">
        <TrendMetric dotClassName="bg-chart-1" label={m.account_billing_trend_spent()} value={formatNumber(trend?.summary.spent ?? 0, locale)} />
        <TrendMetric dotClassName="bg-chart-2" label={m.account_billing_trend_top_up()} value={formatNumber(trend?.summary.toppedUp ?? 0, locale)} />
        <TrendMetric label={m.account_billing_trend_net_spend()} value={formatSignedAmount(netSpend, locale)} />
      </dl>
      {isTrendLoading ? (
        <Skeleton className="h-56 rounded-md" />
      ) : isTrendError ? (
        <div className="flex h-56 items-center justify-center rounded-md bg-muted px-4 text-center text-sm text-destructive">
          {m.account_billing_trend_error()}
        </div>
      ) : (
        <ChartContainer
          className="h-56 w-full aspect-auto"
          config={{
            spent: { ...chartConfig.spent, label: m.account_billing_trend_spent() },
            toppedUp: { ...chartConfig.toppedUp, label: m.account_billing_trend_top_up() },
          }}
        >
          <AreaChart accessibilityLayer data={chartItems} margin={{ bottom: 8, left: 0, right: 16, top: 12 }}>
            <defs>
              <linearGradient id="billing-spent" x1="0" x2="0" y1="0" y2="1">
                <stop offset="8%" stopColor="var(--color-spent)" stopOpacity={0.22} />
                <stop offset="92%" stopColor="var(--color-spent)" stopOpacity={0.03} />
              </linearGradient>
              <linearGradient id="billing-topped-up" x1="0" x2="0" y1="0" y2="1">
                <stop offset="8%" stopColor="var(--color-toppedUp)" stopOpacity={0.18} />
                <stop offset="92%" stopColor="var(--color-toppedUp)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis
              axisLine={false}
              dataKey="label"
              minTickGap={24}
              tickLine={false}
              tickMargin={10}
            />
            <YAxis
              axisLine={false}
              tickFormatter={(value: number | string) => formatNumber(Number(value), locale)}
              tickLine={false}
              tickMargin={8}
              width={44}
            />
            <ChartTooltip
              content={(
                <ChartTooltipContent
                  formatter={(value, name) => (
                    <div className="flex min-w-40 items-center justify-between gap-4">
                      <span className="text-muted-foreground">
                        {name === 'spent' ? m.account_billing_trend_spent() : m.account_billing_trend_top_up()}
                      </span>
                      <span className="font-mono font-medium text-foreground tabular-nums">
                        {formatNumber(Number(value), locale)}
                      </span>
                    </div>
                  )}
                  labelFormatter={(_, payload) => {
                    const date = payload?.[0]?.payload?.date
                    return typeof date === 'string' ? formatDate(`${date}T00:00:00.000Z`, locale) : ''
                  }}
                />
              )}
              cursor={false}
            />
            <Area
              dataKey="toppedUp"
              fill="url(#billing-topped-up)"
              fillOpacity={1}
              name="toppedUp"
              stroke="var(--color-toppedUp)"
              strokeWidth={2}
              type="monotone"
            />
            <Area
              dataKey="spent"
              fill="url(#billing-spent)"
              fillOpacity={1}
              name="spent"
              stroke="var(--color-spent)"
              strokeWidth={2}
              type="monotone"
            />
          </AreaChart>
        </ChartContainer>
      )}
    </section>
  )
}

function BillingTrendRangeControl({
  m,
  onChange,
  value,
}: {
  m: WebMessages
  onChange(range: BillingTrendRange): void
  value: BillingTrendRange
}) {
  const ranges: BillingTrendRange[] = ['7d', '30d', '3mo']
  return (
    <ToggleGroup type="single" size="sm" aria-label={m.account_billing_trend_title()} className="gap-0.5 rounded-md bg-muted p-0.5"
      value={value} onValueChange={(next) => { if (next) onChange(next as BillingTrendRange) }}>
      {ranges.map((range) => <ToggleGroupItem key={range} value={range}
        className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
        {billingTrendRangeLabel(range, m)}
      </ToggleGroupItem>)}
    </ToggleGroup>
  )
}

function TrendMetric({ dotClassName, label, value }: { dotClassName?: string; label: string; value: string }) {
  return (
    <div className="grid content-start gap-1">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {dotClassName ? <span aria-hidden="true" className={`size-1.5 rounded-full ${dotClassName}`} /> : null}{label}
      </dt>
      <dd className="m-0 text-xl leading-7 font-medium tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

/** "2,975.853" → ["2,975", ".853"]: the fraction is set a step quieter than the whole part. */
function splitFraction(value: string): [string, string] {
  // Both supported locales write the decimal point as "." and group thousands with ",".
  const point = value.lastIndexOf('.')
  return point > 0 ? [value.slice(0, point), value.slice(point)] : [value, '']
}

function formatTrendDate(date: string, locale: MinaLocale): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  if (locale === 'zh-Hans') {
    return `${value.getUTCMonth() + 1}/${value.getUTCDate()}`
  }
  return `${value.getUTCMonth() + 1}/${value.getUTCDate()}`
}
