import type { AdminPricingModel, AdminPricingSummary } from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { formatModelCount, pricingKindLabel } from '../domain/admin-pricing-domain'

/** More than this and the callout becomes a list to scroll rather than a nudge. */
const UNCOVERED_PREVIEW_LIMIT = 6

interface AdminPricingCoverageProps {
  locale: MinaLocale
  m: WebMessages
  onPriceModel(model: AdminPricingModel): void
  summary: AdminPricingSummary | undefined
  uncovered: readonly AdminPricingModel[]
}

/**
 * Coverage first, volume second. The number that changes what an operator does
 * is how many sellable models have no live price — those are hidden from every
 * model picker in the product, which is a silent outage rather than an error.
 */
export function AdminPricingCoverage({
  locale,
  m,
  onPriceModel,
  summary,
  uncovered,
}: AdminPricingCoverageProps) {
  const preview = uncovered.slice(0, UNCOVERED_PREVIEW_LIMIT)
  const remaining = uncovered.length - preview.length

  return (
    <div className="grid gap-4">
      <dl className="m-0 grid grid-cols-4 divide-x divide-border rounded-md border border-border max-sm:grid-cols-2 max-sm:divide-x-0">
        <SummaryCell
          label={m.admin_pricing_summary_models()}
          locale={locale}
          value={summary?.modelCount}
        />
        <SummaryCell
          label={m.admin_pricing_summary_priced()}
          locale={locale}
          value={summary?.pricedModelCount}
        />
        <SummaryCell
          label={m.admin_pricing_summary_unpriced()}
          locale={locale}
          tone={summary && summary.unpricedModelCount > 0 ? 'warning' : undefined}
          value={summary?.unpricedModelCount}
        />
        <SummaryCell
          label={m.admin_pricing_summary_rules()}
          locale={locale}
          value={summary?.activeRuleCount}
        />
      </dl>

      {uncovered.length === 0 ? null : (
        <section className="grid gap-2 rounded-md bg-muted px-4 py-3">
          <div className="grid gap-0.5">
            <h2 className="m-0 flex items-center gap-2 text-sm font-medium text-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
              {m.admin_pricing_uncovered_title({ count: formatModelCount(uncovered.length, locale) })}
            </h2>
            <p className="m-0 pl-3.5 text-xs text-muted-foreground">
              {m.admin_pricing_uncovered_description()}
            </p>
          </div>
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {preview.map((model) => (
              <li
                className="flex min-h-8 items-center gap-3 rounded-md pr-1 pl-3.5 text-sm transition-colors hover:bg-accent"
                key={`${model.taskKind}:${model.provider}:${model.model}`}
              >
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {model.displayName}
                </span>
                <span className="hidden truncate font-mono text-xs text-muted-foreground sm:block">
                  {model.provider} / {model.model}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {pricingKindLabel(model.taskKind, m)}
                </span>
                <Button
                  className="shrink-0"
                  onClick={() => onPriceModel(model)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {m.admin_pricing_uncovered_action()}
                </Button>
              </li>
            ))}
          </ul>
          {remaining > 0 ? (
            <p className="m-0 px-2 text-xs text-muted-foreground">
              {m.admin_pricing_uncovered_more({ count: formatModelCount(remaining, locale) })}
            </p>
          ) : null}
        </section>
      )}
    </div>
  )
}

function SummaryCell({
  label,
  locale,
  tone,
  value,
}: {
  label: string
  locale: MinaLocale
  tone?: 'warning' | undefined
  value: number | undefined
}) {
  return (
    <div className="grid gap-1 px-4 py-3">
      <dt className="m-0 text-xs text-muted-foreground">{label}</dt>
      {/* Fixed height so the row does not jump when the counts arrive. */}
      <dd className={cn(
        'm-0 h-6 text-base font-semibold tabular-nums',
        tone === 'warning' ? 'text-warning' : 'text-foreground',
      )}>
        {value === undefined ? '—' : formatModelCount(value, locale)}
      </dd>
    </div>
  )
}
