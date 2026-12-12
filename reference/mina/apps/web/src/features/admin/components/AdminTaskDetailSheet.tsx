import { useState } from 'react'
import type { AdminTaskDetail, AdminTaskListItem } from '@mina/contracts/modules/admin'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import { Wallet } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { AdminTaskMediaGrid } from './AdminTaskMedia'
import { DetailFacts, DetailHistoryRow, DetailIdentifier, DetailSection, DetailStats } from './AdminDetailSheet'
import { formatSignedAmount } from '../../account/components/billing/billing-domain'
import { formatDateTime } from '../domain/admin-user-domain'
import {
  taskCredentialLabel,
  formatCost,
  formatDuration,
  taskKindLabel,
  taskModeLabel,
  taskOwnerName,
  taskStatusLabel,
} from '../domain/admin-task-domain'

interface AdminTaskDetailSheetProps {
  detail: AdminTaskDetail | undefined
  errorMessage?: string | undefined
  isLoading: boolean
  item: AdminTaskListItem | undefined
  locale: MinaLocale
  m: WebMessages
  onOpenBilling(userId: string): void
  onOpenChange(open: boolean): void
}

export function AdminTaskDetailSheet({
  detail,
  errorMessage,
  isLoading,
  item,
  locale,
  m,
  onOpenBilling,
  onOpenChange,
}: AdminTaskDetailSheetProps) {
  // The row the operator clicked renders the header immediately; the detail
  // request only fills in the config, media and ledger below it.
  const task = detail?.task
  const owner = detail?.owner ?? item?.owner
  const status = task?.status ?? item?.status

  const error = item?.error ?? task?.error
  const prompt = task?.config.prompt ?? item?.prompt

  return (
    <Sheet onOpenChange={onOpenChange} open={Boolean(item)}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-2xl" side="right">
        <SheetHeader className="gap-2 border-b border-border px-5 pt-5 pb-4">
          <div className="flex flex-wrap items-center gap-2 pr-6 text-xs">
            {status ? <span className={cn('flex items-center gap-1.5 font-medium', status === 'failed' ? 'text-destructive' : 'text-foreground')}>
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', statusDotClassName(status))} />{taskStatusLabel(status, m)}
            </span> : null}
            {item ? <span className="text-muted-foreground">{[taskKindLabel(item.kind, m), taskModeLabel(item.mode, m), taskCredentialLabel(item, m)].join(' · ')}</span> : null}
          </div>
          <SheetTitle className="text-base break-all">{item?.model ?? task?.model ?? m.admin_tasks_detail_title()}</SheetTitle>
          <SheetDescription className="text-xs">
            {[owner ? taskOwnerName(owner, m) : '', formatDateTime(item?.createdAt, locale)].filter(Boolean).join(' · ')}
          </SheetDescription>
        </SheetHeader>

        {item ? <DetailStats items={[
          { label: m.admin_tasks_table_cost(), value: formatCost(item.actualCost ?? item.estimatedCost, locale) ?? '—' },
          { label: m.admin_tasks_table_duration(), value: formatDuration(item.durationMs, locale) ?? '—' },
          { label: m.admin_tasks_detail_usage(), value: `${formatNumber(item.usageAmount, locale)} ${item.usageMetric}` },
        ]} /> : null}

        {errorMessage ? <p className="m-0 px-5 py-6 text-sm text-destructive">{errorMessage}</p> : (
          <div className="grid divide-y divide-border">
            {error ? <DetailSection title={m.admin_tasks_detail_error_section()}>
              <div className="grid gap-1.5 rounded-md bg-destructive/5 px-3 py-2.5">
                <p className="m-0 text-caption leading-6 text-foreground">{error.message}</p>
                <span className="font-mono text-xs text-destructive">{error.code}</span>
                {error.debugMessage ? <p className="m-0 font-mono text-xs break-all text-muted-foreground">{error.debugMessage}</p> : null}
              </div>
            </DetailSection> : null}

            {isLoading ? <div className="grid gap-3 px-5 py-4"><Skeleton className="h-32 rounded-md" /><Skeleton className="h-16 rounded-md" /></div> : null}

            {detail && detail.resources.length ? <DetailSection title={m.admin_tasks_detail_resources()}>
              <AdminTaskMediaGrid m={m} resources={detail.resources} taskId={detail.task.id} />
            </DetailSection> : null}

            {prompt ? <DetailSection title={m.admin_tasks_detail_prompt()}>
              <PromptText text={prompt} m={m} />
            </DetailSection> : null}

            {owner ? <DetailSection title={m.admin_tasks_detail_owner()} action={owner.userId ? (
              <Button onClick={() => onOpenBilling(owner.userId ?? '')} size="xs" type="button" variant="ghost"><Wallet aria-hidden="true" />{m.admin_tasks_detail_open_billing()}</Button>
            ) : null}>
              <div className="grid gap-0.5">
                <span className="text-sm text-foreground">{taskOwnerName(owner, m)}</span>
                <span className="text-xs text-muted-foreground">{owner.email ?? owner.accountId}</span>
              </div>
            </DetailSection> : null}

            <DetailSection title={m.admin_tasks_detail_timeline()}>
              <DetailFacts items={[
                { label: m.admin_tasks_table_created(), value: formatDateTime(item?.createdAt, locale) },
                { label: m.admin_tasks_detail_submitted(), value: formatDateTime(task?.submittedAt, locale) },
                { label: m.admin_tasks_detail_started(), value: formatDateTime(item?.startedAt, locale) },
                { label: m.admin_tasks_detail_completed(), value: formatDateTime(item?.completedAt, locale) },
              ]} />
            </DetailSection>

            {task && Object.keys(task.config.params).length > 0 ? <DetailSection collapsible count={Object.keys(task.config.params).length} title={m.admin_tasks_detail_params()}>
              <DetailFacts items={Object.entries(task.config.params).map(([key, value]) => ({ label: key, value: <span className="font-mono text-xs">{formatParamValue(value)}</span> }))} />
            </DetailSection> : null}

            {detail ? <DetailSection collapsible count={detail.transactions.length} title={m.admin_tasks_detail_billing()}>
              {detail.transactions.length === 0 ? <p className="m-0 py-2 text-caption text-muted-foreground">{m.admin_tasks_detail_empty_billing()}</p>
                : detail.transactions.map((transaction) => <DetailHistoryRow key={transaction.id} primary={transaction.description}
                  secondary={formatDateTime(transaction.createdAt, locale)} meta={formatSignedAmount(transaction.amount, locale)} />)}
            </DetailSection> : null}

            <DetailSection collapsible title={m.admin_detail_identifiers()}>
              <DetailIdentifier label={m.admin_tasks_detail_task_id()} value={task?.id ?? item?.id} />
              <DetailIdentifier label={m.admin_tasks_detail_external_id()} value={item?.externalTaskId} />
              <DetailIdentifier label={m.admin_tasks_filter_provider()} value={item?.provider ?? task?.provider} />
              <DetailIdentifier label={m.admin_tasks_detail_provider_status()} value={task?.providerStatus} />
            </DetailSection>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

const statusDotClassName = (status: string): string =>
  status === 'succeeded' ? 'bg-success' : status === 'failed' ? 'bg-destructive' : status === 'cancelled' ? 'bg-foreground-quaternary' : 'bg-warning'

/** A long prompt reads as a few lines with a way to see the rest, not a wall of text. */
function PromptText({ text, m }: { text: string; m: WebMessages }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 240
  return <div className="grid gap-1.5">
    <p className={cn('m-0 text-caption leading-6 whitespace-pre-wrap text-foreground-secondary', long && !open && 'line-clamp-4')}>{text}</p>
    {long ? <Button className="justify-self-start px-0" onClick={() => setOpen(value => !value)} size="xs" type="button" variant="link">
      {open ? m.admin_detail_collapse() : m.admin_detail_expand()}
    </Button> : null}
  </div>
}

const formatParamValue = (value: unknown): string => {
  if (value === null || value === undefined) {
    return '—'
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}
