import type { BillingModelSpend } from '@mina/contracts/modules/billing'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../../lib/i18n-messages'
import { taskKindLabel } from './billing-domain'

interface BillingModelSpendPanelProps {
  isLoading: boolean
  locale: MinaLocale
  m: WebMessages
  models: readonly BillingModelSpend[]
  nameOf(model: string): string
  /** The ledger's model filter, so the row it narrows to stays marked. */
  selected: { model: string; provider: string }
  onSelect(model: BillingModelSpend | undefined): void
}

/**
 * Where the credits went, model by model, over the trend's range: the largest first, each with its
 * share, its number of uses and, for a language model, the tokens read and written. Choosing a row
 * narrows the ledger below to it; choosing it again shows everything.
 */
export function BillingModelSpendPanel({ isLoading, locale, m, models, nameOf, onSelect, selected }: BillingModelSpendPanelProps) {
  const total = models.reduce((sum, item) => sum + item.spent, 0)
  const isSelected = (item: BillingModelSpend) => selected.model === item.model && (!selected.provider || selected.provider === (item.provider ?? ''))

  return (
    <section aria-labelledby="billing-models-title" className="grid min-w-0 content-start gap-3">
      <div className="grid gap-0.5">
        <h3 id="billing-models-title" className="m-0 text-sm font-semibold text-foreground">{m.account_billing_models_title()}</h3>
        <p className="m-0 text-xs leading-5 text-muted-foreground">{m.account_billing_models_description()}</p>
      </div>
      {isLoading ? (
        <div className="grid gap-2">
          <Skeleton className="h-14 rounded-md" />
          <Skeleton className="h-14 rounded-md" />
        </div>
      ) : models.length === 0 ? (
        <p className="m-0 rounded-md bg-muted px-4 py-8 text-center text-sm text-muted-foreground">
          {m.account_billing_models_empty()}
        </p>
      ) : (
        <ul className="m-0 -mx-2 grid list-none gap-0.5 p-0" aria-label={m.account_billing_models_title()}>
          {models.map((item) => {
            const share = total > 0 ? item.spent / total : 0
            const active = isSelected(item)
            const facts = [
              item.taskKind ? taskKindLabel(item.taskKind, m) : undefined,
              m.account_billing_models_count({ count: formatNumber(item.count, locale) }),
              item.inputTokens !== undefined || item.outputTokens !== undefined
                ? m.account_billing_models_tokens({ input: formatNumber(item.inputTokens ?? 0, locale), output: formatNumber(item.outputTokens ?? 0, locale) })
                : undefined,
            ].filter(Boolean).join(' · ')
            return (
              <li key={`${item.taskKind ?? ''}:${item.provider ?? ''}:${item.model}`}>
                <Button
                  aria-pressed={active}
                  className={cn('grid h-auto w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 rounded-md px-2 py-2 text-left font-normal whitespace-normal hover:bg-accent',
                    active && 'bg-accent')}
                  onClick={() => onSelect(active ? undefined : item)}
                  type="button"
                  variant="ghost"
                >
                  <span className="truncate text-caption font-medium text-foreground" title={item.model}>{nameOf(item.model)}</span>
                  <span className="text-caption font-medium text-foreground tabular-nums">{formatNumber(item.spent, locale)}</span>
                  <span aria-hidden className="col-span-2 h-1 overflow-hidden rounded-full bg-muted">
                    <span className={cn('block h-full rounded-full', active ? 'bg-foreground-secondary' : 'bg-foreground-quaternary')} style={{ width: `${Math.max(share * 100, 1)}%` }} />
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{facts}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{formatNumber(Math.round(share * 1000) / 10, locale)}%</span>
                </Button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
