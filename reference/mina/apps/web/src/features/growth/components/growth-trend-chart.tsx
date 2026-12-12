import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import type { GrowthOverview } from '@mina/contracts/modules/growth'
import { formatNumber, formatDate } from '@mina/i18n'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@mina/ui/components/chart'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { useI18n } from '../../../app/i18n-provider'
import { formatMoney } from '../../payments/domain/money'

export function GrowthTrendChart({ data }: { data: GrowthOverview }) {
  const { messages: m, locale } = useI18n()
  const [metric, setMetric] = useState<'amountMinor' | 'orderCount'>('amountMinor')
  const amount = metric === 'amountMinor'
  const title = amount ? m.growth_trend_amount() : m.growth_trend_orders()
  const empty = data.summary.paidOrderCount === 0
  const dateLabel = (date: string) => formatDate(`${date}T00:00:00.000Z`, locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
  return <section aria-label={m.growth_trend_title()} className="grid min-w-0 content-start gap-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1.5"><h2 className="m-0 text-sm font-semibold">{m.growth_trend_title()}</h2><HoverTooltip label={`${m.growth_trend_description()} ${m.growth_timezone()}`}><span tabIndex={0} className="rounded-sm text-micro text-muted-foreground tabular-nums focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{dateLabel(data.from)} – {dateLabel(data.to)} · UTC</span></HoverTooltip></div>
      <ToggleGroup type="single" value={metric} onValueChange={v => { if (v) setMetric(v as typeof metric) }} size="sm" className="gap-0.5 rounded-md bg-muted p-0.5" aria-label={m.growth_trend_title()}>
        <ToggleGroupItem value="amountMinor" className="h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{m.growth_trend_amount()}</ToggleGroupItem>
        <ToggleGroupItem value="orderCount" className="h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{m.growth_trend_orders()}</ToggleGroupItem>
      </ToggleGroup>
    </div>
    <div className="relative min-w-0">
      <ChartContainer className="h-64 w-full aspect-auto sm:h-72" config={{ value: { color: 'var(--chart-1)', label: title } }}>
        <BarChart accessibilityLayer data={data.trend} margin={{ top: 12, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border-subtle)" />
          <XAxis dataKey="date" axisLine={false} tickLine={false} minTickGap={40} tickMargin={12} tickFormatter={v => formatDate(`${v}T00:00:00.000Z`, locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })} />
          <YAxis axisLine={false} tickLine={false} width={44} allowDecimals={false} {...(empty ? { domain: [0, 1] as [number, number], allowDecimals: true } : {})} tickFormatter={v => empty ? (Number(v) === 0 ? '0' : '') : formatNumber(amount ? Number(v) / 100 : Number(v), locale, { notation: 'compact' })} />
          {!empty ? <ChartTooltip cursor={{ fill: 'var(--muted)' }} content={<ChartTooltipContent
            labelFormatter={(_, payload) => formatDate(`${payload?.[0]?.payload?.date}T00:00:00.000Z`, locale, { timeZone: 'UTC' })}
            formatter={value => <div className="flex w-full items-center justify-between gap-5"><span className="text-muted-foreground">{title}</span><span className="font-medium tabular-nums">{amount ? formatMoney(Number(value), 'CNY', locale) : formatNumber(Number(value), locale)}</span></div>} />} /> : null}
          <Bar dataKey={metric} name="value" fill="var(--color-value)" radius={[2, 2, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      {empty ? <div className="pointer-events-none absolute inset-0 grid place-items-center px-8 pb-8"><div className="grid max-w-64 gap-2 bg-background px-4 py-3 text-center"><p className="m-0 text-caption font-medium text-foreground-secondary">{m.growth_empty_trend_title()}</p><p className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_empty_trend()}</p></div></div> : null}
    </div>
  </section>
}
