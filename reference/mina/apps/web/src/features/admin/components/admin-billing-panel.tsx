import { useEffect, useState } from 'react'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
import type { BillingTransaction, BillingTrendRange } from '@mina/contracts/modules/billing'
import { Wallet } from 'lucide-react'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useCursorPage } from '../../../lib/use-cursor-page'
import { BillingLedgerView } from '../../account/components/billing/BillingLedgerView'
import { useBillingLedgerFilters } from '../../account/components/billing/use-billing-ledger-filters'
import {
  useAdminUserBillingOverview,
  useAdminUserBillingTransactionDetail,
  useAdminUserBillingTransactions,
  useAdminUserBillingTrend,
} from '../hooks/use-admin-billing'
import { useAdminUserDetail } from '../hooks/use-admin-users'
import { AdminPageShell } from './AdminPageShell'
import { AdminUserPicker } from './AdminUserPicker'

const pageSize = 10

interface AdminBillingPanelProps {
  /** From the route's `userId` search param, so the page is deep-linkable. */
  initialUserId?: string | undefined
  onUserChange(userId: string | undefined): void
}

/**
 * Any user's billing page, read by an administrator. It mounts the same ledger
 * the user sees on their own account rather than a parallel admin-only view, so
 * a support answer given here matches what the user is looking at.
 */
export function AdminBillingPanel({ initialUserId, onUserChange }: AdminBillingPanelProps) {
  const { locale, messages: m } = useI18n()
  const [pickedUser, setPickedUser] = useState<AdminUserSummary | undefined>(undefined)
  const [userId, setUserId] = useState<string | undefined>(initialUserId)
  const [selectedTransaction, setSelectedTransaction] = useState<BillingTransaction | undefined>(undefined)
  const [trendRange, setTrendRange] = useState<BillingTrendRange>('30d')
  const filters = useBillingLedgerFilters(pageSize)

  // A deep link carries an id, not a user. The picker still has to render the
  // person, so an id the operator did not pick here is resolved on arrival.
  const linkedUserQuery = useAdminUserDetail(pickedUser || !userId ? undefined : userId)
  const selectedUser = pickedUser?.id === userId ? pickedUser : linkedUserQuery.data?.user

  const overviewQuery = useAdminUserBillingOverview(userId)
  const trendQuery = useAdminUserBillingTrend(userId, trendRange)
  const transactionsQuery = useAdminUserBillingTransactions(userId, filters.query)
  const detailQuery = useAdminUserBillingTransactionDetail(userId, selectedTransaction?.id)
  const page = useCursorPage(transactionsQuery, pageSize, `${userId ?? ''}:${JSON.stringify(filters.query)}`)

  // A row dialog left open while the operator switches accounts would show one
  // user's transaction against another user's ledger.
  useEffect(() => {
    setSelectedTransaction(undefined)
  }, [userId])

  const selectUser = (user: AdminUserSummary | undefined) => {
    setPickedUser(user)
    setUserId(user?.id)
    onUserChange(user?.id)
  }

  return (
    <AdminPageShell description={m.admin_billing_description()} title={m.admin_billing_title()}>
      <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
        <AdminUserPicker locale={locale} m={m} onSelect={selectUser} selected={selectedUser} />

        {userId ? null : (
          <div className="grid justify-items-center gap-2 px-4 py-14 text-center">
            <Wallet aria-hidden="true" className="size-5 text-foreground-quaternary" strokeWidth={1.75} />
            <p className="m-0 text-sm font-medium text-foreground">{m.admin_billing_select_prompt_title()}</p>
            <p className="m-0 max-w-sm text-sm text-muted-foreground">
              {m.admin_billing_select_prompt_description()}
            </p>
          </div>
        )}
      </section>

      {!userId ? null : overviewQuery.isError ? (
        <p className="m-0 rounded-md border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {getErrorMessage(overviewQuery.error, m.admin_billing_overview_error())}
        </p>
      ) : (
        <BillingLedgerView
          detail={detailQuery.data}
          {...(detailQuery.isError
            ? { detailErrorMessage: getErrorMessage(detailQuery.error, m.account_billing_detail_error()) }
            : {})}
          filters={filters}
          isDetailLoading={detailQuery.isLoading}
          isOverviewLoading={overviewQuery.isLoading}
          isTransactionsFetching={transactionsQuery.isFetching}
          isTransactionsLoading={transactionsQuery.isLoading}
          isTrendError={trendQuery.isError}
          isTrendLoading={trendQuery.isLoading}
          locale={locale}
          m={m}
          onSelectTransaction={setSelectedTransaction}
          onTrendRangeChange={setTrendRange}
          overview={overviewQuery.data?.overview}
          page={page}
          selectedTransaction={selectedTransaction}
          {...(transactionsQuery.isError
            ? { transactionsErrorMessage: getErrorMessage(transactionsQuery.error, m.account_billing_transactions_error()) }
            : {})}
          trend={trendQuery.data}
          trendRange={trendRange}
        />
      )}
    </AdminPageShell>
  )
}
