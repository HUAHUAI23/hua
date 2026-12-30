import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { formatNumber, type MinaLocale } from '@mina/i18n'
import type { AgentExecutionPlanPage, AgentExecutionSummary, AgentPlanQuote } from '@mina/contracts/modules/agent-kernel'
import { useI18n } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import { agentKeys } from '../../agent-plaza/api/agent-keys'

type Item = AgentExecutionPlanPage['items'][number]
const PAGE_SIZE = 20
const amount = (n: number, locale: MinaLocale) => formatNumber(n, locale, { maximumFractionDigits: 6 })
const source = (m: WebMessages, pricing: AgentPlanQuote['pricing']) => {
  switch (pricing) {
    case 'platform': return m.agent_execution_platform()
    case 'byok': return m.agent_execution_byok()
    case 'mixed': return m.agent_execution_mixed()
    case 'free': return m.agent_execution_free()
    default: return m.agent_execution_unavailable()
  }
}

const status = (m: WebMessages, item: Item) => {
  if (item.status === 'declined') return m.agent_execution_declined()
  if (item.status === 'skipped') return m.agent_execution_skipped()
  if (item.status === 'pending') return m.agent_execution_waiting()
  if (item.settlement === 'succeeded') return m.agent_execution_succeeded()
  if (item.settlement === 'failed') return m.agent_execution_failed()
  if (item.settlement === 'cancelled') return m.agent_execution_cancelled()
  return item.cancellationRequested ? m.agent_execution_cancel_requested() : m.agent_execution_running()
}

export const usePlanExpired = (plan?: AgentExecutionSummary) => {
  const [, refresh] = useState(0)
  const expiry = plan?.status === 'proposed' && !plan.generation ? Date.parse(plan.expiresAt) : undefined
  useEffect(() => {
    if (!expiry || expiry <= Date.now()) return
    const timer = setTimeout(() => refresh(value => value + 1), Math.max(1, expiry - Date.now() + 5))
    return () => clearTimeout(timer)
  }, [expiry])
  return plan?.status === 'expired' || Boolean(expiry && expiry <= Date.now())
}

const cap = (m: WebMessages, locale: MinaLocale, price: Pick<AgentPlanQuote, 'credits' | 'pricing'>) =>
  price.pricing === 'unavailable' || price.credits === undefined ? m.agent_execution_unavailable()
    : price.pricing === 'free' || price.pricing === 'byok' ? source(m, price.pricing)
      : price.pricing === 'mixed'
        ? [m.agent_execution_maximum({ amount: amount(price.credits, locale) }), source(m, price.pricing)].join(' · ')
        : m.agent_execution_maximum({ amount: amount(price.credits, locale) })

function PlanItems({ sessionId, plan }: { sessionId: string; plan: AgentExecutionSummary }) {
  const { messages: m, locale } = useI18n()
  const [offset, setOffset] = useState(0)
  const query = useQuery({
    queryKey: [...agentKeys.session(sessionId), 'plans', plan.planId, plan.status, plan.pending, plan.accepted, plan.settled, plan.totals?.cancelling, offset],
    queryFn: ({ signal }) => agentsClient.sessions.plan(sessionId, plan.planId, offset, PAGE_SIZE, signal),
    retry: false,
  })
  const page = query.data
  if (query.isPending) return <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-label={m.agent_execution_waiting()} />
  if (!page || page.plan.planHash !== plan.planHash) return <div role="alert">{m.agent_execution_load_failed()}
    <Button size="xs" variant="link" onClick={() => void query.refetch()}>{m.agent_execution_recheck()}</Button>
  </div>
  return <div className="grid min-w-0 gap-1">
    <ol start={offset + 1} className="m-0 max-h-52 min-w-0 divide-y divide-border overflow-y-auto overscroll-contain pr-1 pl-0" tabIndex={0}>
      {page.items.map(item => <li key={item.ordinal} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-1 py-1.5 [overflow-wrap:anywhere] text-foreground-secondary">
        <span aria-hidden="true">{item.ordinal + 1}.</span>
        <div>
        <div className="font-medium text-foreground">{item.label}{item.automatic ? <span className="ml-1 text-xs text-warning">{m.agent_execution_automatic()}</span> : null}</div>
        {item.credits && item.pricing !== 'byok' ? <div>{cap(m, locale, item)}</div> : null}
        {page.plan.status === 'committed' ? <div>{status(m, item)}{item.spent ? ` · ${m.agent_execution_charged({ amount: amount(item.spent, locale) })}` : ''}</div> : null}
        {(item.charges?.length ?? 0) > 1 ? item.charges?.map((charge, index) =>
          <div className="mt-1 border-l border-border pl-2" key={index}>{charge.label}{charge.credits && charge.pricing !== 'byok' ? ` · ${cap(m, locale, charge)}` : ''}</div>) : null}
        {item.units?.map(unit => <div key={unit.label}>{unit.label} ×{unit.count}</div>)}
        </div>
      </li>)}
    </ol>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <Button size="xs" variant="ghost" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{m.agent_execution_previous()}</Button>
      <span aria-live="polite">{m.agent_execution_page({ start: offset + 1, end: offset + page.items.length, total: page.plan.quote.total })}</span>
      <Button size="xs" variant="ghost" disabled={!page.nextOffset} onClick={() => page.nextOffset && setOffset(page.nextOffset)}>{m.agent_execution_next()}</Button>
    </div>
  </div>
}


export function ExecutionPlan({ sessionId, plan }: { sessionId: string; plan: AgentExecutionSummary }) {
  const { messages: m, locale } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const { quote, totals } = plan
  const expired = usePlanExpired(plan)
  const invalid = plan.status === 'superseded' || plan.status === 'rejected'
  const { generation } = plan
  const platform = Boolean(quote.credits && (quote.pricing === 'platform' || quote.pricing === 'mixed'))
  return <div className="grid min-w-0 gap-1.5 text-xs leading-5 break-words text-foreground-secondary tabular-nums">
    {generation?.change ? <p role="status" className="m-0 text-warning">{({
      cost: m.agent_generation_changed_cost, scope: m.agent_generation_changed_scope,
      source: m.agent_generation_changed_source, inputs: m.agent_generation_changed_inputs,
    })[generation.change]()}</p> : null}
    {!generation ? <div className="font-medium text-foreground">{m.agent_execution_scope({ total: quote.total, automatic: quote.automatic })}</div>
      : generation.kind === 'video' && quote.automatic ? <div className="font-medium text-foreground">{m.agent_generation_prerequisites({ count: quote.automatic })}</div> : null}
    {plan.scopeSummary && plan.status === 'proposed' ? <p className="m-0 [overflow-wrap:anywhere]">{plan.scopeSummary}</p> : null}
    {quote.pricing === 'unavailable' || quote.credits === undefined ? <div role="alert" className="text-warning">{m.agent_execution_unavailable()}</div>
      : platform && plan.status === 'proposed' ? <div className="text-foreground">{quote.pricing === 'mixed' && generation
        ? m.agent_generation_mixed({ count: generation.platformItems, amount: amount(quote.credits, locale) })
        : m.agent_generation_estimate({ amount: amount(quote.credits, locale) })}</div> : null}
    {expired || invalid ? <span role="status" className="text-warning">{expired ? m.api_error_agent_plan_expired() : m.api_error_agent_plan_changed()}</span>
      : plan.status === 'proposed' ? null : <div role="status">
        <div>{m.agent_execution_accepted({ accepted: plan.accepted, pending: plan.pending })}</div>
        {totals ? <>
          {totals.skipped || totals.declined ? <div>{m.agent_execution_omitted({ skipped: totals.skipped, declined: totals.declined })}</div> : null}
          {platform ? <div>{m.agent_execution_settlement({ spent: amount(totals.spent, locale), reserved: amount(totals.reserved, locale), released: amount(totals.released, locale) })}</div> : null}
          {totals.cancelling ? <div className="text-warning">{m.agent_execution_cancelling({ count: totals.cancelling })}</div> : null}
        </> : null}
      </div>}
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded-sm font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)">{m.agent_execution_details({ count: quote.total })}</summary>
      {expanded ? <PlanItems key={plan.planId} sessionId={sessionId} plan={plan} /> : null}
    </details>
  </div>
}
