import { useState } from 'react'
import type { AdminTaskAggregate, AdminTaskFacetBucket } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { ChevronDown } from 'lucide-react'

import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import {
  formatCost,
  formatDuration,
  taskKindLabel,
  taskStatusLabel,
  type AdminTaskFilterKey,
} from '../domain/admin-task-domain'

interface AdminTaskAggregatePanelProps {
  aggregate: AdminTaskAggregate | undefined
  errorMessage?: string | undefined
  isLoading: boolean
  locale: MinaLocale
  m: WebMessages
  /** Applying a facet narrows the same query the table and these counts share. */
  onApplyFacet(key: AdminTaskFilterKey, value: string): void
}

/**
 * The aggregation over the current filter: totals first, then the same result
 * grouped five ways. Every bar is a filter — selecting one narrows the table
 * and re-runs the aggregation, so the counts always describe what is on screen
 * and drilling down is a sequence of clicks rather than a query language.
 */
export function AdminTaskAggregatePanel({
  aggregate,
  errorMessage,
  isLoading,
  locale,
  m,
  onApplyFacet,
}: AdminTaskAggregatePanelProps) {
  // The breakdown is for drilling in; the totals are what a glance needs, so it starts folded.
  const [isOpen, setOpen] = useState(false)

  if (isLoading && !aggregate) {
    return <Skeleton className="h-40 rounded-md" />
  }
  if (errorMessage) {
    return (
      <p className="m-0 rounded-md border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        {errorMessage}
      </p>
    )
  }
  if (!aggregate) {
    return null
  }

  const { totals } = aggregate

  return (
    <section className="grid rounded-md border border-border">
      <dl className="m-0 grid grid-cols-7 divide-x divide-border max-xl:grid-cols-4 max-xl:divide-x-0 max-sm:grid-cols-2">
        <Stat label={m.admin_tasks_summary_tasks()} value={formatNumber(totals.taskCount, locale)} />
        <Stat
          label={m.admin_tasks_summary_succeeded()}
          value={formatNumber(totals.succeededCount, locale)}
        />
        <Stat
          {...(totals.failedCount > 0 ? { className: 'text-destructive' } : {})}
          label={m.admin_tasks_summary_failed()}
          value={formatNumber(totals.failedCount, locale)}
        />
        <Stat label={m.admin_tasks_summary_running()} value={formatNumber(totals.runningCount, locale)} />
        <Stat
          label={m.admin_tasks_summary_cost()}
          value={formatCost(totals.actualCost, locale) ?? '—'}
        />
        <Stat label={m.admin_tasks_summary_accounts()} value={formatNumber(totals.accountCount, locale)} />
        <Stat
          label={m.admin_tasks_summary_avg_duration()}
          value={formatDuration(
            totals.averageDurationMs === undefined ? undefined : Math.round(totals.averageDurationMs),
            locale,
          ) ?? '—'}
        />
      </dl>

      <div className="border-t border-border px-2 py-1">
        <button
          aria-expanded={isOpen}
          className="flex h-8 w-full items-center gap-1.5 rounded-md border-0 bg-transparent px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          <ChevronDown
            aria-hidden="true"
            className={cn('size-3.5 transition-transform', isOpen ? '' : '-rotate-90')}
          />
          {isOpen ? m.admin_tasks_facet_toggle_hide() : m.admin_tasks_facet_toggle_show()}
          {isOpen ? <span className="ml-auto">{m.admin_tasks_facet_hint()}</span> : null}
        </button>

        {isOpen ? (
          <div className="grid grid-cols-5 gap-5 px-2 pt-2 pb-3 max-xl:grid-cols-3 max-sm:grid-cols-1">
            <Facet
              buckets={aggregate.byStatus}
              labelOf={(bucket) => taskStatusLabel(bucket.key as never, m)}
              locale={locale}
              m={m}
              onSelect={(value) => onApplyFacet('status', value)}
              title={m.admin_tasks_facet_status()}
            />
            <Facet
              buckets={aggregate.byKind}
              labelOf={(bucket) => taskKindLabel(bucket.key as never, m)}
              locale={locale}
              m={m}
              onSelect={(value) => onApplyFacet('kind', value)}
              title={m.admin_tasks_facet_kind()}
            />
            <Facet
              buckets={aggregate.byProvider}
              locale={locale}
              m={m}
              onSelect={(value) => onApplyFacet('provider', value)}
              title={m.admin_tasks_facet_provider()}
            />
            <Facet
              buckets={aggregate.byModel}
              locale={locale}
              m={m}
              onSelect={(value) => onApplyFacet('model', value)}
              title={m.admin_tasks_facet_model()}
            />
            <Facet
              buckets={aggregate.byAccount}
              labelOf={(bucket) => bucket.label ?? bucket.key}
              locale={locale}
              m={m}
              onSelect={(value) => onApplyFacet('accountId', value)}
              title={m.admin_tasks_facet_account()}
            />
          </div>
        ) : null}
      </div>
    </section>
  )
}

function Stat({ className, label, value }: { className?: string; label: string; value: string }) {
  return (
    <div className="grid gap-1 px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('m-0 text-base font-semibold tabular-nums text-foreground', className)}>
        {value}
      </dd>
    </div>
  )
}

function Facet({
  buckets,
  labelOf,
  locale,
  m,
  onSelect,
  title,
}: {
  buckets: AdminTaskFacetBucket[]
  labelOf?(bucket: AdminTaskFacetBucket): string
  locale: MinaLocale
  m: WebMessages
  onSelect(value: string): void
  title: string
}) {
  const max = buckets.reduce((largest, bucket) => Math.max(largest, bucket.taskCount), 0)

  return (
    <section className="grid min-w-0 content-start gap-2">
      <h3 className="m-0 text-xs font-medium text-foreground-secondary">{title}</h3>
      {buckets.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">{m.admin_tasks_facet_empty()}</p>
      ) : (
        <ul className="m-0 grid list-none gap-1 p-0">
          {buckets.map((bucket) => (
            <li key={bucket.key}>
              <button
                className="grid w-full gap-1 rounded-md border-0 bg-transparent px-1.5 py-1 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
                onClick={() => onSelect(bucket.key)}
                type="button"
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-xs text-foreground-secondary">
                    {labelOf?.(bucket) ?? bucket.key}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {formatNumber(bucket.taskCount, locale)}
                  </span>
                </span>
                <span className="block h-1 overflow-hidden rounded-full bg-surface-container-high">
                  <span
                    aria-hidden="true"
                    className="block h-full rounded-full bg-foreground-quaternary"
                    style={{ width: `${max > 0 ? (bucket.taskCount / max) * 100 : 0}%` }}
                  />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
