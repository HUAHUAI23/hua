import type { ReactNode } from 'react'
import type {
  BillingOverview,
  BillingTransaction,
  BillingTransactionDetail,
  BillingTrendRange,
  BillingTrendResponse,
} from '@mina/contracts/modules/billing'
import type { MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../../lib/i18n-messages'
import type { CursorPageResult } from '../../../../lib/use-cursor-page'
import { BillingFilters } from './BillingFilters'
import { BillingModelSpendPanel } from './BillingModelSpendPanel'
import { BillingTransactionDetailDialog } from './BillingTransactionDetailDialog'
import { BillingTransactionsTable } from './BillingTransactionsTable'
import { BillingOverviewStrip, BillingTrendChart } from './BillingTrendPanel'
import { billingStatusLabel } from './billing-domain'
import type { BillingLedgerFilters } from './use-billing-ledger-filters'
import { useBillingModelNames } from './use-billing-model-names'

interface BillingLedgerViewProps {
  balanceAction?: ReactNode
  detail: BillingTransactionDetail | undefined
  detailErrorMessage?: string | undefined
  filters: BillingLedgerFilters
  isDetailLoading: boolean
  isOverviewLoading: boolean
  isTrendError: boolean
  isTrendLoading: boolean
  isTransactionsFetching: boolean
  isTransactionsLoading: boolean
  locale: MinaLocale
  m: WebMessages
  onSelectTransaction(transaction: BillingTransaction | undefined): void
  onTrendRangeChange(range: BillingTrendRange): void
  overview: BillingOverview | undefined
  page: CursorPageResult<BillingTransaction>
  selectedTransaction: BillingTransaction | undefined
  transactionsErrorMessage?: string | undefined
  trend: BillingTrendResponse | undefined
  trendRange: BillingTrendRange
}

/**
 * The whole billing surface — trend, filters, ledger and the row dialog — with
 * no opinion about whose account it is. The account page mounts it against the
 * signed-in account and the administration console against a picked user, and
 * every filter and column stays identical between the two.
 */
export function BillingLedgerView({
  balanceAction,
  detail,
  detailErrorMessage,
  filters,
  isDetailLoading,
  isOverviewLoading,
  isTrendError,
  isTrendLoading,
  isTransactionsFetching,
  isTransactionsLoading,
  locale,
  m,
  onSelectTransaction,
  onTrendRangeChange,
  overview,
  page,
  selectedTransaction,
  transactionsErrorMessage,
  trend,
  trendRange,
}: BillingLedgerViewProps) {
  const nameOf = useBillingModelNames()
  const models = trend?.models ?? []
  return (
    <>
      <BillingOverviewStrip
        balance={overview?.creditBalance}
        balanceAction={balanceAction}
        isBalanceLoading={isOverviewLoading}
        locale={locale}
        m={m}
        status={overview ? billingStatusLabel(overview.billingStatus, m) : undefined}
      />

      {/* The plot takes the wide column; where the credits went is the short breakdown beside it. */}
      <div className="grid items-start gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <BillingTrendChart isTrendError={isTrendError} isTrendLoading={isTrendLoading} locale={locale} m={m}
          onRangeChange={onTrendRangeChange} range={trendRange} trend={trend} />
        <div className="xl:border-l xl:border-border xl:pl-10">
          <BillingModelSpendPanel
            isLoading={isTrendLoading}
            locale={locale}
            m={m}
            models={models}
            nameOf={nameOf}
            onSelect={(model) => {
              filters.updateFilter('provider', model?.provider ?? '')
              filters.updateFilter('model', model?.model ?? '')
            }}
            selected={{ model: filters.filters.model, provider: filters.filters.provider }}
          />
        </div>
      </div>

      <section aria-labelledby="billing-ledger-title" className="grid gap-3 border-t border-border pt-6">
        <div className="flex items-end justify-between gap-4">
          <div className="grid gap-0.5">
            <h3 id="billing-ledger-title" className="m-0 text-sm font-semibold text-foreground">{m.account_billing_transactions_title()}</h3>
            <span className="text-xs text-muted-foreground">{m.account_billing_transactions_count({ count: page.items.length })}</span>
          </div>
          {isTransactionsFetching && !isTransactionsLoading ? <span className="text-xs text-muted-foreground">{m.account_billing_transactions_loading_more()}</span> : null}
        </div>
        <div className="overflow-hidden rounded-md border border-border bg-background">
          <BillingFilters
            dateRange={filters.dateRange}
            filters={filters.filters}
            locale={locale}
            m={m}
            models={models}
            nameOf={nameOf}
            onDateRangeChange={filters.updateDateRange}
            onReset={filters.reset}
            onUpdate={filters.updateFilter}
          />
          <BillingTransactionsTable
            canNextPage={page.canNextPage}
            canPreviousPage={page.canPreviousPage}
            {...(transactionsErrorMessage ? { errorMessage: transactionsErrorMessage } : {})}
            isFetching={isTransactionsFetching}
            isLoading={isTransactionsLoading}
            items={page.items}
            locale={locale}
            m={m}
            nameOf={nameOf}
            onNextPage={page.goNextPage}
            onPreviousPage={page.goPreviousPage}
            onRowSelect={onSelectTransaction}
            pageCount={page.pageCount}
            pagination={page.pagination}
            setPagination={page.setPagination}
          />
        </div>
      </section>

      <BillingTransactionDetailDialog
        detail={detail}
        {...(detailErrorMessage ? { errorMessage: detailErrorMessage } : {})}
        isLoading={isDetailLoading}
        locale={locale}
        m={m}
        nameOf={nameOf}
        onOpenChange={(open) => {
          if (!open) {
            onSelectTransaction(undefined)
          }
        }}
        transaction={selectedTransaction}
      />
    </>
  )
}
