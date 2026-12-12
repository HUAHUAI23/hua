import type { BillingTransaction, BillingTransactionDetail } from '@mina/contracts/modules/billing'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import { Badge } from '@mina/ui/components/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Skeleton } from '@mina/ui/components/skeleton'

import type { WebMessages } from '../../../../lib/i18n-messages'
import {
  billingMetricLabel,
  formatSignedAmount,
  formatTransactionTime,
  metadataNumberValue,
  metadataStringValue,
  taskKindLabel,
  transactionTypeLabel,
} from './billing-domain'

interface BillingTransactionDetailDialogProps {
  detail: BillingTransactionDetail | undefined
  /** Set when the detail request failed; the dialog renders it in place. */
  errorMessage?: string | undefined
  isLoading: boolean
  locale: MinaLocale
  m: WebMessages
  nameOf(model: string): string
  onOpenChange(open: boolean): void
  transaction: BillingTransaction | undefined
}

/**
 * Presentational: the caller owns the detail request, because the same dialog
 * serves a user reading their own ledger and an administrator reading someone
 * else's, and those are two different endpoints.
 */
export function BillingTransactionDetailDialog({
  detail,
  errorMessage,
  isLoading,
  locale,
  m,
  nameOf,
  onOpenChange,
  transaction,
}: BillingTransactionDetailDialogProps) {
  // The row the reader clicked renders the summary immediately; the request
  // only fills in the trace below it.
  const item = detail?.transaction ?? transaction

  return (
    <Dialog onOpenChange={onOpenChange} open={Boolean(transaction)}>
      <DialogContent className="max-h-[86dvh] max-w-[calc(100%-1rem)] overflow-y-auto rounded-md p-5 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{m.account_billing_detail_title()}</DialogTitle>
          <DialogDescription>
            {item ? `${transactionTypeLabel(item.type, m)} · ${formatTransactionTime(item.createdAt, locale)}` : ''}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="grid gap-3">
            <Skeleton className="h-20 rounded-md" />
            <Skeleton className="h-32 rounded-md" />
            <Skeleton className="h-24 rounded-md" />
          </div>
        ) : errorMessage ? (
          <div className="rounded-md border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : item ? (
          <div className="grid gap-4">
            <DetailSection title={m.account_billing_detail_summary()}>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 max-sm:grid-cols-1">
                <DetailItem label={m.account_billing_table_amount()} value={formatSignedAmount(item.amount, locale)} />
                <DetailItem label={m.account_billing_table_balance()} value={formatNumber(item.balanceAfter, locale)} />
                <DetailItem label={m.account_billing_detail_transaction_id()} value={item.id} />
                <DetailItem label={m.account_billing_detail_source_id()} value={item.sourceId ?? m.account_billing_detail_not_available()} />
              </div>
            </DetailSection>

            <DetailSection title={m.account_billing_detail_dimensions()}>
              <div className="flex flex-wrap gap-2">
                {item.taskKind ? <DimensionBadge label={taskKindLabel(item.taskKind, m)} /> : null}
                {item.provider ? <DimensionBadge label={item.provider} /> : null}
                {item.model ? <DimensionBadge label={nameOf(item.model)} title={item.model} /> : null}
                {item.billingMetric ? <DimensionBadge label={billingMetricLabel(item.billingMetric, m)} /> : null}
              </div>
            </DetailSection>

            {item.type === 'ai_usage' ? (
              <AiUsageSection locale={locale} m={m} transaction={item} />
            ) : null}

            {detail?.workflowTrace ? (
              <DetailSection title={m.account_billing_detail_workflow_trace()}>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 max-sm:grid-cols-1">
                  <DetailItem label={m.account_billing_detail_workflow_id()} value={detail.workflowTrace.workflowId} />
                  <DetailItem label={m.account_billing_detail_workflow_run_id()} value={detail.workflowTrace.workflowRunId} />
                  <DetailItem label={m.account_billing_detail_node_id()} value={detail.workflowTrace.nodeId} />
                  <DetailItem
                    label={m.account_billing_detail_workflow_version()}
                    value={formatNumber(detail.workflowTrace.workflowVersion, locale)}
                  />
                </div>
              </DetailSection>
            ) : null}

            {detail?.task ? (
              <DetailSection title={m.account_billing_detail_generation_config()}>
                <div className="grid gap-3">
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 max-sm:grid-cols-1">
                    <DetailItem label={m.account_billing_detail_task_id()} value={detail.task.id} />
                    <DetailItem label={m.account_billing_detail_task_status()} value={detail.task.status} />
                    <DetailItem label={m.account_billing_detail_prompt()} value={detail.task.config.prompt} />
                    <DetailItem
                      label={m.account_billing_detail_usage()}
                      value={`${formatNumber(detail.task.cost.usage.amount, locale)} ${billingMetricLabel(detail.task.cost.usage.metric, m)}`}
                    />
                  </div>
                  <KeyValueList
                    emptyLabel={m.account_billing_detail_not_available()}
                    items={detail.task.config.params}
                    locale={locale}
                  />
                </div>
              </DetailSection>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function AiUsageSection({
  locale,
  m,
  transaction,
}: {
  locale: MinaLocale
  m: WebMessages
  transaction: BillingTransaction
}) {
  const inputTokens = metadataNumberValue(transaction.metadata, 'inputTokens')
  const outputTokens = metadataNumberValue(transaction.metadata, 'outputTokens')
  const totalTokens = metadataNumberValue(transaction.metadata, 'totalTokens')
  const cost = (amount: string, unit: string): string | undefined => {
    const value = metadataNumberValue(transaction.metadata, amount)
    const price = metadataNumberValue(transaction.metadata, unit)
    return value === undefined || price === undefined ? undefined
      : m.account_billing_detail_cost_value({ cost: formatNumber(value, locale), price: formatNumber(Math.round(price * 1000 * 1e6) / 1e6, locale) })
  }
  const inputCost = cost('inputCost', 'inputUnitPrice')
  const outputCost = cost('outputCost', 'outputUnitPrice')

  return (
    <DetailSection title={m.account_billing_detail_ai_usage()}>
      <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-3 max-md:grid-cols-1">
        <DetailItem label={m.account_billing_detail_input_tokens()} value={tokenValue(inputTokens, locale, m)} />
        <DetailItem label={m.account_billing_detail_output_tokens()} value={tokenValue(outputTokens, locale, m)} />
        <DetailItem label={m.account_billing_detail_total_tokens()} value={tokenValue(totalTokens, locale, m)} />
        {inputCost ? <DetailItem label={m.account_billing_detail_input_cost()} value={inputCost} /> : null}
        {outputCost ? <DetailItem label={m.account_billing_detail_output_cost()} value={outputCost} /> : null}
        {inputCost || outputCost ? <span className="max-md:hidden" /> : null}
        <DetailItem label={m.account_billing_detail_run_id()} value={metadataStringValue(transaction.metadata, 'runId') ?? m.account_billing_detail_not_available()} />
        <DetailItem label={m.account_billing_detail_step_id()} value={metadataStringValue(transaction.metadata, 'stepId') ?? m.account_billing_detail_not_available()} />
        <DetailItem label={m.account_billing_detail_trace_id()} value={metadataStringValue(transaction.metadata, 'llmTraceId') ?? m.account_billing_detail_not_available()} />
      </div>
    </DetailSection>
  )
}

function tokenValue(value: number | undefined, locale: MinaLocale, m: WebMessages): string {
  return value === undefined ? m.account_billing_detail_not_available() : formatNumber(value, locale)
}

function DetailSection({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <section className="grid min-w-0 gap-3 rounded-md border border-border bg-surface-container-low p-4">
      <h4 className="m-0 text-sm font-medium text-foreground">{title}</h4>
      {children}
    </section>
  )
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 overflow-hidden gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-sm text-foreground [overflow-wrap:anywhere]">{value}</span>
    </div>
  )
}

function DimensionBadge({ label, title }: { label: string; title?: string }) {
  return (
    <Badge title={title} className="max-w-full truncate rounded-md border-border bg-surface-container-lowest text-foreground-secondary" variant="outline">
      {label}
    </Badge>
  )
}

function KeyValueList({
  emptyLabel,
  items,
  locale,
}: {
  emptyLabel: string
  items: Record<string, unknown>
  locale: MinaLocale
}) {
  const entries = Object.entries(items)
  if (entries.length === 0) {
    return <span className="text-sm text-foreground-secondary">{emptyLabel}</span>
  }
  return (
    <div className="grid min-w-0 gap-2 rounded-md bg-surface-container-lowest p-3">
      {entries.map(([key, value]) => (
        <div className="grid min-w-0 grid-cols-[minmax(7rem,0.35fr)_minmax(0,1fr)] gap-3 max-sm:grid-cols-1" key={key}>
          <span className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{key}</span>
          <span className="min-w-0 break-words text-sm text-foreground [overflow-wrap:anywhere]">{formatConfigValue(value, locale)}</span>
        </div>
      ))}
    </div>
  )
}

function formatConfigValue(value: unknown, locale: MinaLocale): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return formatNumber(value, locale)
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'boolean') {
    return String(value)
  }
  if (value === null || value === undefined) {
    return '-'
  }
  return JSON.stringify(value)
}
