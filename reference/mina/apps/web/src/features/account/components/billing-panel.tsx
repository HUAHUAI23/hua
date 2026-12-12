import { useState } from 'react'

import { Button } from '@mina/ui/components/button'
import type { BillingTransaction, BillingTrendRange } from '@mina/contracts/modules/billing'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useCursorPage } from '../../../lib/use-cursor-page'
import {
  useBillingOverview,
  useBillingTransactionDetail,
  useBillingTransactions,
  useBillingTrend,
} from '../hooks/use-account-queries'
import { AccountPageShell } from './account-page-shell'
import { BillingLedgerView } from './billing/BillingLedgerView'
import { useBillingLedgerFilters } from './billing/use-billing-ledger-filters'
import { CreditTopUpDialog } from './billing/credit-top-up-dialog'

const pageSize = 10

export function BillingPanel() {
  const { locale, messages: m } = useI18n()
  const [selectedTransaction, setSelectedTransaction] = useState<BillingTransaction | undefined>(undefined)
  const [trendRange, setTrendRange] = useState<BillingTrendRange>('30d')
  const [topUp, setTopUp] = useState(false)
  const filters = useBillingLedgerFilters(pageSize)
  const overviewQuery = useBillingOverview()
  const trendQuery = useBillingTrend(trendRange)
  const transactionsQuery = useBillingTransactions(filters.query)
  const transactionDetailQuery = useBillingTransactionDetail(selectedTransaction?.id)
  const page = useCursorPage(transactionsQuery, pageSize, filters.query)

  return (
    <AccountPageShell
      contentClassName="max-w-7xl content-start"
      title={m.account_billing_title()}
    >
      <section className="mx-auto grid w-full max-w-7xl gap-8">
        <BillingLedgerView
          balanceAction={<Button className="px-4" onClick={() => setTopUp(true)}>{m.credit_top_up_button()}</Button>}
          detail={transactionDetailQuery.data}
          {...(transactionDetailQuery.isError
            ? { detailErrorMessage: getErrorMessage(transactionDetailQuery.error, m.account_billing_detail_error()) }
            : {})}
          filters={filters}
          isDetailLoading={transactionDetailQuery.isLoading}
          isOverviewLoading={overviewQuery.isLoading}
          isTransactionsFetching={transactionsQuery.isFetching}
          isTransactionsLoading={transactionsQuery.isLoading}
          isTrendError={trendQuery.isError}
          isTrendLoading={trendQuery.isLoading}
          locale={locale}
          m={m}
          onSelectTransaction={setSelectedTransaction}
          onTrendRangeChange={setTrendRange}
          overview={overviewQuery.data}
          page={page}
          selectedTransaction={selectedTransaction}
          {...(transactionsQuery.isError
            ? { transactionsErrorMessage: getErrorMessage(transactionsQuery.error, m.account_billing_transactions_error()) }
            : {})}
          trend={trendQuery.data}
          trendRange={trendRange}
        />
      </section>
      <CreditTopUpDialog open={topUp} onClose={() => setTopUp(false)} />
    </AccountPageShell>
  )
}
