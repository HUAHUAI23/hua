import { useEffect, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import { KnowledgeCallStateSchema, KnowledgeModelPurposeSchema, KnowledgeReconcileCostSchema, type KnowledgeUsageCall, type KnowledgeUsageListQuery } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { ApiClientError } from '../../../../lib/http'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'

export const knowledgeUsd = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value)
const stateLabel = (m: WebMessages, state: string) => state === 'pending' ? m.knowledge_usage_pending() : state === 'unknown' ? m.knowledge_usage_unknown() : knowledgeLabel(m, state)
function ReconcileForm({ initial, close }: { initial: KnowledgeUsageCall; close(): void }) {
  const m = useMessages(), [current, setCurrent] = useState(initial), [latest, setLatest] = useState<KnowledgeUsageCall>(), [error, setError] = useState<unknown>(), [closing, setClosing] = useState(false)
  const defaults = { costUsd: initial.reconciliation?.costUsd.toString() ?? '', reference: initial.reconciliation?.reference ?? '', reason: '' }
  const mutation = useKnowledgeMutation((value: typeof defaults) => knowledgeApi.reconcileCost(initial.id, KnowledgeReconcileCostSchema.parse({ expectedFingerprint: current.receiptFingerprint, ...value, costUsd: value.costUsd.trim() ? Number(value.costUsd) : NaN })))
  const form = useForm({ defaultValues: defaults, onSubmit: async ({ value, formApi }) => {
    setError(undefined)
    try { await mutation.mutateAsync(value); formApi.reset(value); close() }
    catch (cause) { setError(cause); if (cause instanceof ApiClientError && cause.status === 409) setLatest(await knowledgeApi.usageCall(initial.id, new AbortController().signal)); throw cause }
  } })
  const save = async () => { try { await form.handleSubmit(); return form.state.isSubmitSuccessful } catch { return false } }
  return <form aria-label={m.knowledge_usage_reconcile()} className="grid gap-3 rounded-md border p-4" onSubmit={event => { event.preventDefault(); void save() }}><form.Subscribe selector={state => ({ value: state.values, dirty: state.isDirty, busy: state.isSubmitting })}>{({ value, dirty, busy }) => <>
    <UnsavedKnowledgeGuard dirty={dirty && !busy} save={save} closing={closing} discard={close} stay={() => setClosing(false)} />
    <h3 className="m-0 text-base font-medium">{m.knowledge_usage_reconcile()}</h3><p className="m-0 text-sm">{m.knowledge_usage_reconcile_hint()}</p>
    <p className="m-0 break-words text-xs text-muted-foreground">{initial.providerRequestId ?? initial.id} · {new Date(initial.startedAt).toLocaleString()}</p>
    <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2"><KnowledgeField label={m.knowledge_usage_declared_cost()}><Input type="number" min={0} max={1000000} step="any" required value={value.costUsd} onChange={event => form.setFieldValue('costUsd', event.target.value)} /></KnowledgeField><KnowledgeField label={m.knowledge_usage_reference()}><Input required maxLength={500} value={value.reference} onChange={event => form.setFieldValue('reference', event.target.value)} /></KnowledgeField><div className="sm:col-span-2"><KnowledgeField label={m.knowledge_reason()}><Textarea required maxLength={2000} value={value.reason} onChange={event => form.setFieldValue('reason', event.target.value)} /></KnowledgeField></div></fieldset>
    <KnowledgeError error={error} />
    {latest ? <div className="grid gap-2 rounded-md border p-3 text-sm"><p className="m-0">{m.knowledge_usage_changed()}</p><p className="m-0">{stateLabel(m, latest.state)} · {latest.costUsd === null ? m.knowledge_usage_unknown() : knowledgeUsd(latest.costUsd)}</p>{latest.state === 'unknown' ? <Button type="button" variant="outline" onClick={() => { setCurrent(latest); setLatest(undefined); setError(undefined) }}>{m.knowledge_confirm_merge()}</Button> : <p className="m-0">{m.knowledge_usage_receipt_arrived()}</p>}</div> : null}
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => dirty ? setClosing(true) : close()}>{m.knowledge_cancel()}</Button><Button type="submit" disabled={busy || Boolean(latest)}>{m.knowledge_usage_save_reconciliation()}</Button></div>
  </>}</form.Subscribe></form>
}
export function KnowledgeUsagePanel({ query, change }: { query: KnowledgeUsageListQuery; change(query: KnowledgeUsageListQuery): void }) {
  const m = useMessages(), [reconcile, setReconcile] = useState<KnowledgeUsageCall>()
  useEffect(() => { setReconcile(undefined) }, [query.page, query.pageSize, query.purpose, query.state, query.jobId])
  const list = useKnowledgeQuery(['usage', query], signal => knowledgeApi.usage(query, signal), true, true)
  const summary = useKnowledgeQuery(['usage-summary'], knowledgeApi.usageSummary)
  return <section aria-label={m.knowledge_usage()} className="grid gap-4">
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_usage_hint()}</p>
    {summary.data ? <div className="grid gap-3 text-sm sm:grid-cols-3"><div className="grid gap-1 rounded-md border p-3"><span>{m.knowledge_usage_daily_budget()}</span><strong className="font-medium">{knowledgeUsd(summary.data.currentDailyBudgetUsageUsd)} / {knowledgeUsd(summary.data.dailyBudgetUsd)}</strong></div><div className="grid gap-1 rounded-md border p-3"><span>{m.knowledge_usage_unresolved()}</span><strong className="font-medium">{knowledgeUsd(summary.data.unresolvedReservedUsd)}</strong></div><div className="grid gap-1 rounded-md border p-3"><span>{m.knowledge_usage_job_budget()}</span><strong className="font-medium">{knowledgeUsd(summary.data.jobBudgetUsd)}</strong></div></div> : null}
    <div className="flex flex-wrap items-end gap-3"><KnowledgeField label={m.knowledge_model_purpose()}><KnowledgeSelect value={query.purpose ?? ''} onValueChange={picked => change({ ...query, page: 1, purpose: picked ? KnowledgeModelPurposeSchema.parse(picked) : undefined })}><KnowledgeOption value="">{m.knowledge_all()}</KnowledgeOption>{KnowledgeModelPurposeSchema.options.map(purpose => <KnowledgeOption key={purpose} value={purpose}>{knowledgeLabel(m, purpose)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField><KnowledgeField label={m.knowledge_usage_receipt_state()}><KnowledgeSelect value={query.state ?? ''} onValueChange={picked => change({ ...query, page: 1, state: picked ? KnowledgeCallStateSchema.parse(picked) : undefined })}><KnowledgeOption value="">{m.knowledge_all()}</KnowledgeOption>{KnowledgeCallStateSchema.options.map(state => <KnowledgeOption key={state} value={state}>{stateLabel(m, state)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField><Button variant="outline" onClick={() => { void list.refetch(); void summary.refetch() }}>{m.knowledge_usage_refresh()}</Button>{query.jobId ? <Button variant="outline" onClick={() => change({ ...query, page: 1, jobId: undefined })}>{m.knowledge_usage_all_jobs()}</Button> : null}</div>
    <KnowledgeError error={list.error ?? summary.error} retry={() => { void list.refetch(); void summary.refetch() }} />
    {reconcile ? <ReconcileForm key={reconcile.id} initial={reconcile} close={() => setReconcile(undefined)} /> : null}
    {list.isLoading ? <p>{m.knowledge_loading()}</p> : !list.data?.items.length ? <p className="text-sm text-muted-foreground">{m.knowledge_usage_empty()}</p> : <ul className="m-0 grid list-none gap-3 p-0">{list.data.items.map(call => <li key={call.id} className="grid min-w-0 gap-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{knowledgeLabel(m, call.purpose)} · {stateLabel(m, call.state)}</span><span className="text-xs text-muted-foreground">{new Date(call.startedAt).toLocaleString()}</span></div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm"><span>{m.knowledge_usage_recorded()}: {call.costUsd === null ? '—' : knowledgeUsd(call.costUsd)}</span><span>{m.knowledge_usage_reserved()}: {knowledgeUsd(call.reservedUsd)}</span><span>{m.knowledge_usage_tokens()}: {call.inputTokens ?? '—'} / {call.outputTokens ?? '—'}</span><span>{call.reconciliation && call.state !== 'succeeded' ? m.knowledge_usage_operator_cost() : call.usageSource === 'provider' ? m.knowledge_usage_provider_tokens() : call.usageSource === 'estimate' ? m.knowledge_usage_estimated() : m.knowledge_usage_unknown()}</span></div>
      {call.reconciliation ? <p className="m-0 break-words text-sm">{m.knowledge_usage_reconciled({ amount: knowledgeUsd(call.reconciliation.costUsd), reference: call.reconciliation.reference })} · {new Date(call.reconciliation.recordedAt).toLocaleString()}<br />{m.knowledge_usage_recorded_by({ operator: call.reconciliation.operatorId })}<br />{call.reconciliation.reason}</p> : null}
      <div className="flex flex-wrap items-center gap-3">{call.state === 'unknown' ? <Button variant="outline" disabled={Boolean(reconcile)} onClick={() => setReconcile(call)}>{m.knowledge_usage_reconcile()}</Button> : null}{call.jobId ? <Link to="/admin/knowledge/imports" search={{ view: 'jobs', job: call.jobId, page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active' }} className="text-sm underline">{m.knowledge_background_jobs()}</Link> : null}<details className="min-w-0 text-xs"><summary className="cursor-pointer">{m.knowledge_usage_receipt_details()}</summary><p className="mb-0 break-all">{call.providerRequestId ?? call.id}{call.errorCode ? ` · ${call.errorCode}` : ''}</p></details></div>
    </li>)}</ul>}
    <div className="flex items-center justify-end gap-3 text-sm"><Button variant="outline" disabled={query.page <= 1 || list.isFetching} onClick={() => change({ ...query, page: query.page - 1 })}>{m.knowledge_previous()}</Button><span>{query.page} / {Math.max(1, Math.ceil((list.data?.total ?? 0) / query.pageSize))}</span><Button variant="outline" disabled={query.page * query.pageSize >= (list.data?.total ?? 0) || list.isFetching} onClick={() => change({ ...query, page: query.page + 1 })}>{m.knowledge_next()}</Button></div>
  </section>
}
