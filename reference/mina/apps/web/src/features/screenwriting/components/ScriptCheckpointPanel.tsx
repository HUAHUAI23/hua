import * as uiMessages from '@mina/i18n/messages'
import { useEffect,useMemo,useRef,useState } from 'react'
import { ArrowLeft, ArrowRight, Check, History, RotateCcw, Search, Loader2 } from 'lucide-react'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import type { ScriptCheckpointRecord,ScriptOverview,ScriptRollbackPreview,ScriptRollbackRequest,ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { scriptCheckpointResultIds } from '@mina/contracts/modules/screenwriting'
import { Input } from '@mina/ui/components/input'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from '@mina/ui/components/dialog'
import { useI18n,useMessages } from '../../../app/i18n-provider'
import { ApiClientError,getErrorMessage } from '../../../lib/http'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { useEpisodeChanges,useScriptCheckpoints,useScriptChecks,useScriptConfirmationHistory,useScriptCheckpointDetail,useScriptDocumentVersion } from '../hooks/use-screenwriting'
import { cn } from '@mina/ui/lib/utils'
import { ScriptHistoryReader } from './ScriptHistoryReader'
import { type CheckLocale } from '../domain/check-presentation'
import { rollbackConflictText } from '../domain/rollback-presentation'
import { groupScriptHistory } from '../domain/history-presentation'
const errorCopy: Record<string, (locale: CheckLocale) => string> = {
  SCRIPT_ROLLBACK_STALE: (locale) => uiMessages.ui_documents_plans_episode_details_or_stage_state_changed_refresh({}, { locale }),
  SCRIPT_STAGE_STATE_CONFLICT: (locale) => uiMessages.ui_stage_state_changed_refresh_the_preview({}, { locale }),
  SCRIPT_ROLLBACK_PREVIEW_EXPIRED: (locale) => uiMessages.ui_the_preview_expired_refresh_it_before_restoring({}, { locale }),
  SCRIPT_ROLLBACK_DEPENDENCY_CONFLICT: (locale) => uiMessages.ui_resolve_the_dependency_conflicts_shown_in_the_preview_first({}, { locale }),
  SCRIPT_ROLLBACK_MANUAL_ACK_REQUIRED: (locale) => uiMessages.ui_review_and_acknowledge_the_manual_edits_in_the_preview({}, { locale }),
}
function RestoreDiff({ item }: { item: ScriptRollbackPreview['documents'][number] }) {
  const diff = useMemo(() => computeDocumentDiff({ before: item.before, after: item.after ?? '', fromVersion: item.fromVersion, toVersion: item.toVersion ?? item.fromVersion + 1 }), [item.before, item.after, item.fromVersion, item.toVersion])
  return <DocumentDiffViewer diff={diff} beforeContent={item.before} afterContent={item.after ?? ''} />
}
const episodeLabel = (from: number, to: number, locale: CheckLocale) => from ? uiMessages.ui_episode_2({ value1: from, value2: from === to ? '' : `–${to}` }, { locale }) : ''

function CheckpointManuscripts({ checkpoint, mode }: { checkpoint: ScriptCheckpointRecord; mode: 'continue' | 'redo_step' }) {
  const { locale } = useI18n()
  const documents = (mode === 'redo_step' ? checkpoint.beforeDocuments : checkpoint.afterDocuments).filter(item => scriptCheckpointResultIds(checkpoint).includes(item.id))
  const [selected, setSelected] = useState('')
  const document = documents.find(item => item.id === selected) ?? documents[0]
  const version = useScriptDocumentVersion(document?.id, document?.version)
  if (!document) return <p className="p-5 text-sm text-muted-foreground">{uiMessages.ui_there_is_no_manuscript_at_this_starting_point({}, { locale })}</p>
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    {documents.length > 1 ? <div className="flex flex-wrap gap-1 border-b border-border px-4 py-2" role="group" aria-label={uiMessages.ui_manuscripts({}, { locale })}>
      {documents.map(item => <Button key={item.id} variant="ghost" aria-pressed={item.id === document.id} className={cn('h-auto min-h-8 whitespace-normal', item.id === document.id && 'bg-accent')} onClick={() => setSelected(item.id)}>{item.title}</Button>)}
    </div> : null}
    <div className="min-h-0 min-w-0 flex-1">
      <ScriptHistoryReader title={`${document.title} · v${document.version}`} content={version.data?.content} loading={version.isPending} error={version.isError} onRetry={() => void version.refetch()} />
    </div>
  </div>
}

export function ScriptCheckpointPanel({ scriptId, stage, run, busy, onOpenChange, onNotice, onRestored, stageOrder = [], stages = [], openRequest = 0 }: {
  scriptId: string; stage: number; run: ScriptStageRun | undefined; busy: boolean; onOpenChange(open: boolean): void; onNotice?(notice: string): void; onRestored?(run: ScriptStageRun): void; stageOrder?: readonly number[]
  stages?: ScriptOverview['stages']
  openRequest?: number
}) {
  const { locale } = useI18n()
  const [open, setOpen] = useState(false), [selected, setSelected] = useState(''), [acknowledged, setAcknowledged] = useState(false)
  const m = useMessages()
  const [search, setSearch] = useState('')
  const [serverSearch, setServerSearch] = useState('')
  useEffect(() => { const timer = setTimeout(() => { setServerSearch(search); setSelected('') }, 250); return () => clearTimeout(timer) }, [search])
  const [mode, setMode] = useState<'continue' | 'redo_step'>('continue')
  const [mobileReading, setMobileReading] = useState(false)
  const selectedRow = useRef<HTMLButtonElement>(null)
  const allHistory = useScriptConfirmationHistory(scriptId, open, { search: serverSearch })
  const episodeChanges = useEpisodeChanges(scriptId, open)
  const [structureError, setStructureError] = useState('')
  // An amend's label carries the manuscript it adopted rather than the step that once wrote it.
  const amendTitle = (item: { kind: string; label?: { stepTitle: string } | undefined }) => item.kind === 'amend'
    ? m.script_history_amend({ title: item.label?.stepTitle ?? '' }) : undefined
  const items = allHistory.data ?? [], chosen = items.find((item) => item.id === selected)
  const detail = useScriptCheckpointDetail(scriptId, chosen?.id, open)
  const chosenStage = chosen?.stage ?? stage
  const history = useScriptCheckpoints(scriptId, chosenStage, false)
  const checks = useScriptChecks(scriptId, chosenStage, open && Boolean(chosen))
  const queriedRun = checks.query.data?.stageRun
  const chosenRun = queriedRun?.stage === chosenStage ? queriedRun : run?.stage === chosenStage ? run : undefined
  const groups = [...new Set([...stageOrder, ...items.map(item => item.stage)])].filter(number => items.some(item => item.stage === number))
  const definition = stages.find(item => item.stage === chosenStage)
  const stageTitle = chosen?.label?.stageTitle || definition?.title || uiMessages.ui_stage({ value1: chosenStage }, { locale })
  const stepTitle = chosen && amendTitle(chosen) ? amendTitle(chosen)! : chosen?.label ? uiMessages.ui_step({ value1: chosen.label.step, value2: chosen.label.stepTitle }, { locale }) : chosen ? uiMessages.ui_step_2({ value1: chosen.resumeState.step }, { locale }) : ''
  const nextStepTitle = definition?.steps.find(item => item.no === chosen?.resumeState.step)?.title
  const nextStage = stages.slice(stages.findIndex(item => item.stage === chosenStage) + 1).find(item => item.status !== 'idle')
  const continuesRecovery = mode === 'continue' && chosen?.resumeState.status === 'stage_done' && nextStage?.status === 'needs_rebase'
  const destination = chosen ? mode === 'redo_step'
    ? uiMessages.ui_return_to_the_start_of_and_run_it_again({ value1: stepTitle }, { locale })
    : chosen.resumeState.status === 'stage_done'
      ? continuesRecovery ? uiMessages.ui_restore_the_final_manuscript_of_then_automatically_start({ value1: stageTitle, value2: nextStage?.title ?? nextStage?.stage }, { locale })
        : uiMessages.ui_restore_the_final_manuscript_of_then_continue_to_the({ value1: stageTitle }, { locale })
      : uiMessages.ui_use_this_manuscript_and_continue_from_step({ value1: chosen.resumeState.step, value2: nextStepTitle ? `「${nextStepTitle}」` : '', value3: nextStepTitle ? `: ${nextStepTitle}` : '' }, { locale })
    : ''
  const [preview, setPreview] = useState<ScriptRollbackPreview>(), [notice, setNotice] = useState('')
  const restoreRequest = useRef<ScriptRollbackRequest | undefined>(undefined)
  const pending = history.preview.isPending || history.restore.isPending
  useEffect(() => { onOpenChange(open); return () => onOpenChange(false) }, [open, onOpenChange])
  useEffect(() => { setOpen(false); setPreview(undefined); setSelected(''); setNotice('') }, [scriptId, stage])
  useEffect(() => { if (open) selectedRow.current?.scrollIntoView({ block: 'nearest' }) }, [open, selected])
  useEffect(() => {
    if (!open || selected || !items.length) return
    setSelected((items.find(item => item.stage === stage && item.kind === 'commit') ?? items.find(item => item.kind === 'commit') ?? items[0])!.id)
  }, [open, selected, allHistory.data, stage])
  useEffect(() => {
    // A committed restore may replace the list before its response arrives.
    // Keep the original request/preview until its outcome is known so a lost
    // response can still be replayed with exactly the same idempotency key.
    if (!selected || !allHistory.isSuccess || allHistory.isFetching || chosen || restoreRequest.current) return
    setSelected(''); setPreview(undefined); setAcknowledged(false); restoreRequest.current = undefined
  }, [selected, chosen, allHistory.isSuccess, allHistory.isFetching])
  const stale = preview && chosenRun?.stateRevision !== preview.expectedStateRevision
  const manual = preview && [...preview.documents, ...preview.drafts].some((item) => item.manualChanges)
  const error = allHistory.error ?? detail.error ?? checks.query.error ?? history.preview.error ?? history.restore.error
  const errorMessage = error instanceof ApiClientError && errorCopy[error.code] ? errorCopy[error.code]!(locale)
    : getErrorMessage(error, uiMessages.ui_could_not_complete_the_operation_refresh_the_preview({}, { locale }))
  const ambiguous = Boolean(restoreRequest.current && history.restore.error
    && (!(history.restore.error instanceof ApiClientError) || history.restore.error.status >= 500))
  const show = () => { setOpen(true); setSearch(''); setSelected(''); setMobileReading(false); setMode('continue'); setPreview(undefined); setNotice(''); restoreRequest.current = undefined; history.preview.reset(); history.restore.reset() }
  useEffect(() => { if (openRequest) show() }, [openRequest])
  const resetPreview = () => { setPreview(undefined); setAcknowledged(false); restoreRequest.current = undefined; history.preview.reset(); history.restore.reset() }
  const refreshPreview = async (nextMode = mode) => {
    if (!selected || !chosenRun?.stateRevision) return
    setMode(nextMode); setMobileReading(true); setPreview(undefined); setAcknowledged(false); restoreRequest.current = undefined; history.restore.reset()
    try { setPreview(await history.preview.mutateAsync({ requestId: crypto.randomUUID(), checkpointId: selected, expectedStateRevision: chosenRun.stateRevision, scope: 'history', mode: nextMode })) } catch { /* Error remains visible with the selected checkpoint. */ }
  }
  const restore = async (retry = false) => {
    if (!preview) return
    if (!retry && (!restoreRequest.current || restoreRequest.current.previewToken !== preview.previewToken || restoreRequest.current.acknowledgeManualChanges !== acknowledged))
      restoreRequest.current = { requestId: crypto.randomUUID(), previewToken: preview.previewToken, expectedStateRevision: preview.expectedStateRevision, acknowledgeManualChanges: acknowledged }
    if (!restoreRequest.current) return
    try {
      const result = await history.restore.mutateAsync(restoreRequest.current)
      setOpen(false); setPreview(undefined)
      const message = result.stageRun.status === 'stage_done'
        ? uiMessages.ui_restored_the_final_manuscript_of_stage_continue_with_the({ value1: result.stageRun.stage }, { locale })
        : uiMessages.ui_restored_continue_from_stage_step({ value1: result.stageRun.stage, value2: result.stageRun.step }, { locale })
      setNotice(message); onNotice?.(message)
      onRestored?.(result.stageRun)
    } catch { /* Reuse the same request ID on a network retry. */ }
  }
  return <>
    <Button variant="ghost" size="sm" onClick={show} aria-label={uiMessages.ui_checkpoints_and_restore({}, { locale })}><History />{uiMessages.ui_writing_history({}, { locale })}</Button>
      {notice && !onNotice ? <span className="text-xs" role="status">{notice}</span> : null}
    <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next) }}><DialogContent className="flex h-[min(48rem,88dvh)] max-h-[900px] w-[calc(100%-2rem)] max-w-5xl! flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="flex-none border-b border-border px-5 py-4 pr-12 text-left"><DialogTitle>{uiMessages.ui_writing_history({}, { locale })}</DialogTitle>
        <DialogDescription>{uiMessages.ui_read_each_step_s_result_or_choose_a_starting({}, { locale })}</DialogDescription></DialogHeader>
      <div className="flex min-h-0 flex-1">
      <nav aria-label={uiMessages.ui_confirmed_steps({}, { locale })} className={cn('min-h-0 w-full shrink-0 overflow-y-auto overscroll-contain bg-sidebar p-3 md:block md:w-64 md:border-r md:border-border', (mobileReading || preview) && 'hidden')}>
        <div className="relative mb-3"><Search className="pointer-events-none absolute left-2 top-2 size-4 text-muted-foreground" /><Input aria-label={uiMessages.ui_search_steps_or_stages({}, { locale })} placeholder={uiMessages.ui_search_steps({}, { locale })} className="pl-8" value={search} onChange={event => setSearch(event.target.value)} /></div>
        {allHistory.isLoading ? <p className="text-sm" role="status">{uiMessages.ui_loading_history({}, { locale })}</p> : !items.length && !allHistory.isError ? <p className="text-sm">{uiMessages.ui_there_are_no_checkpoints_yet({}, { locale })}</p> : null}
        {allHistory.isError ? <Button variant="outline" onClick={() => void allHistory.refetch()}>{uiMessages.ui_reload_history({}, { locale })}</Button> : null}
        <div className="space-y-3">
          {groups.map(number => <section key={number} className="py-1">
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{items.find(item => item.stage === number && item.label?.stageTitle)?.label?.stageTitle || uiMessages.ui_stage({ value1: number }, { locale })}</h3>
            {groupScriptHistory(items, number, search).map(group => <div key={group.key} className="mt-2">
              {group.from ? <h4 className="px-2 py-1 text-xs font-semibold">{episodeLabel(group.from, group.to, locale)}</h4> : null}
              {group.items.map(item => <button type="button" key={item.id} ref={selected === item.id ? selectedRow : undefined} disabled={pending || ambiguous} aria-pressed={selected === item.id}
              onClick={() => { setSelected(item.id); setMobileReading(true); setMode('continue'); resetPreview() }} className={cn('flex min-h-8 w-full items-start gap-2 rounded-md px-3 py-2.5 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:opacity-50', selected === item.id && 'bg-accent')}>
              <span className="min-w-0 flex-1 break-words"><span className="block font-medium">{amendTitle(item) ?? (item.label ? uiMessages.ui_step({ value1: item.label.step, value2: item.label.stepTitle }, { locale }) : uiMessages.ui_earlier_confirmation({ value1: item.sequence }, { locale }))}</span><span className="mt-1 block text-xs text-muted-foreground">{[episodeLabel(item.cursorFrom, item.cursorTo, locale), item.kind === 'amend' && item.results[0]?.beforeVersion ? `v${item.results[0].beforeVersion} → v${item.results[0].afterVersion}` : item.label?.finalized ? uiMessages.script_authoring_stage_result({}, { locale }) : uiMessages.ui_confirmed({}, { locale })].filter(Boolean).join(' · ')}</span>
              <time className="mt-1 block text-xs text-muted-foreground" dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(locale)}</time></span>
              <Check className={cn('mt-0.5 size-4 shrink-0', selected !== item.id && 'invisible')} />
            </button>)}</div>)}
          </section>)}
          {items.some(item => item.kind === 'baseline' || item.kind === 'restore') ? <details className="px-2 py-1"><summary className="cursor-pointer text-xs text-muted-foreground">{uiMessages.ui_baselines_and_restores({}, { locale })}</summary>{items.filter(item => item.kind === 'baseline' || item.kind === 'restore').map(item => <Button key={item.id} variant="ghost" className="h-auto min-h-8 w-full justify-start whitespace-normal text-left" disabled={pending || ambiguous} aria-pressed={selected === item.id} onClick={() => { setSelected(item.id); setMobileReading(true); setMode('continue'); resetPreview() }}>{uiMessages.ui_stage_step({ value1: item.stage, value2: item.resumeState.step }, { locale })} · {item.kind === 'baseline' ? uiMessages.ui_baseline({}, { locale }) : uiMessages.ui_restore({}, { locale })} #{item.sequence}</Button>)}</details> : null}
          {episodeChanges.list.data?.length ? <section className="py-1" aria-label={m.script_history_structure()}>
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{m.script_history_structure()}</h3>
            {episodeChanges.list.data.map(change => <div key={change.id} className="group grid rounded-md px-3 py-2.5 text-sm hover:bg-accent">
              <span className={cn('break-words', change.undoneAt && 'text-muted-foreground line-through')}>{change.summary}</span>
              {/* Time and the one action share a line, so the summary keeps the full width. */}
              <span className="mt-1 flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
                <time className="min-w-0 truncate" dateTime={change.createdAt}>{new Date(change.createdAt).toLocaleString(locale)}</time>
                {change.undoneAt ? <span className="flex-none">{m.script_history_structure_undone()}</span> : null}
              {!change.undoneAt ? <Button size="xs" variant="ghost" className="ml-auto flex-none font-normal text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                title={m.script_history_structure_undo_hint()} disabled={busy || pending || episodeChanges.undo.isPending}
                onClick={() => { setStructureError(''); episodeChanges.undo.mutate(change.id, {
                  onSuccess: () => { const notice = m.script_history_structure_undone_notice({ summary: change.summary }); setNotice(notice); onNotice?.(notice) },
                  onError: error => setStructureError(getErrorMessage(error, m.script_workbench_action_failed())) }) }}>
                {episodeChanges.undo.isPending && episodeChanges.undo.variables === change.id ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}{m.script_history_structure_undo()}
              </Button> : null}
              </span>
            </div>)}
            {structureError ? <p role="alert" className="px-3 text-xs text-destructive">{structureError}</p> : null}
          </section> : null}
          {allHistory.hasNextPage ? <Button variant="ghost" disabled={allHistory.isFetchingNextPage} onClick={() => void allHistory.fetchNextPage()}>{m.screenwriting_history_load_more()}</Button> : null}
        </div>
      </nav>
      <div className={cn('min-h-0 min-w-0 flex-1 flex-col md:flex', !mobileReading && !preview ? 'hidden' : 'flex')}>
        <div className="flex-none space-y-3 border-b border-border px-5 py-3">
        <Button className="md:hidden" size="sm" variant="ghost" disabled={pending || ambiguous} onClick={() => { setMobileReading(false); resetPreview() }}><ArrowLeft />{uiMessages.ui_back_to_manuscripts({}, { locale })}</Button>
        {chosen ? <div><p className="text-xs text-muted-foreground">{stageTitle} · {episodeLabel(chosen.cursorFrom, chosen.cursorTo, locale) || new Date(chosen.createdAt).toLocaleString(locale)}</p><h3 className="mt-1 break-words text-sm font-semibold">{stepTitle}</h3></div> : <p className="text-sm text-muted-foreground">{uiMessages.ui_choose_a_confirmed_manuscript({}, { locale })}</p>}
        {preview && chosen ? <p className="text-xs leading-5 text-muted-foreground">{destination}</p> : null}
        </div>
        <div className={cn('min-h-0 flex-1', preview ? 'space-y-4 overflow-y-auto overscroll-contain p-5' : 'flex flex-col overflow-hidden')}>
        {!preview && chosen && detail.isPending ? <p role="status" className="p-5 text-sm text-muted-foreground">{uiMessages.ui_loading_history({}, { locale })}</p> : null}
        {!preview && chosen && detail.isError ? <Button variant="ghost" className="self-start" onClick={() => void detail.refetch()}>{m.ui_reload_history()}</Button> : null}
        {!preview && chosen && detail.data ? <CheckpointManuscripts key={`${chosen.id}-${mode}`} checkpoint={detail.data} mode="continue" /> : null}
        {preview && error && !ambiguous ? <p role="alert" className="text-sm text-destructive">{errorMessage}</p> : null}
        {ambiguous ? <p role="alert" className="text-sm">{uiMessages.ui_no_restore_result_was_received_it_may_have_completed({}, { locale })}</p> : stale ? <p role="alert" className="text-sm text-destructive">{uiMessages.ui_the_stage_changed_refresh_the_preview({}, { locale })}</p> : null}
        {preview ? <>
          {preview.conflicts.map((item, index) => <p key={index} role="alert" className="rounded border border-destructive/40 p-3 text-sm">{rollbackConflictText(item, locale)}
            {item.documentId ? ` ${preview.documents.find((document) => document.id === item.documentId)?.title ?? uiMessages.ui_related_document({}, { locale })}` : ''}{item.stage ? ` · ${uiMessages.ui_stage_2({}, { locale })} ${item.stage}` : ''}</p>)}
          <p className="rounded-md bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">{m.script_history_rollback_hint()}</p>
          <h3 className="text-sm font-medium">{uiMessages.ui_review_restore_impact({}, { locale })}</h3>
          <p className="text-xs leading-5 text-muted-foreground">{uiMessages.ui_the_current_manuscripts_below_will_be_replaced_versions_and({}, { locale })}
            {m.script_restore_continue()}</p>
          {!preview.documents.length ? <p className="text-xs text-muted-foreground">{uiMessages.ui_this_restore_does_not_change_saved_document_content({}, { locale })}</p> : null}
          {preview.documents.map((item) => <details key={item.id} className="min-w-0 border-b border-border py-3"><summary className="cursor-pointer break-words text-sm">{item.title} · v{item.fromVersion} → {item.toVersion === null ? uiMessages.ui_remove_from_current_draft({}, { locale }) : `v${item.toVersion}`} {item.manualChanges ? uiMessages.ui_includes_manual_edits({}, { locale }) : ''}</summary>
            <p className="my-2 text-xs text-muted-foreground">{uiMessages.ui_restoring_appends_a_new_version_and_keeps_the_old({}, { locale })}</p><RestoreDiff item={item} /></details>)}
          {preview.drafts.length ? <p className="text-xs">{uiMessages.ui_pending_drafts_will_be_rejected({ value1: preview.drafts.length }, { locale })}{preview.drafts.map((item) => item.title).join('、')}</p> : null}
          {preview.downstreamStages.length ? <p className="text-sm leading-6">{m.script_downstream_marked_stale({ stages: preview.downstreamStages.map(number => items.find(item => item.stage === number && item.label?.stageTitle)?.label?.stageTitle ?? number).join(locale === 'zh-Hans' ? '、' : ', ') })}</p> : null}
          {manual ? <label className="flex items-start gap-2 border-t border-border pt-4 text-sm leading-6"><Checkbox className="mt-1" checked={acknowledged} disabled={pending || ambiguous} onCheckedChange={(value) => setAcknowledged(value === true)} />{uiMessages.ui_i_reviewed_the_manual_edits_above_and_agree_to({}, { locale })}</label> : null}
        </> : null}
        </div>
      </div>
      </div>
      <footer className="flex flex-none flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
        {!preview && error && !ambiguous ? <p role="alert" className="basis-full text-sm text-destructive">{errorMessage}</p> : null}
        {preview ? <Button className="mr-auto" variant="ghost" disabled={pending || ambiguous} onClick={resetPreview}><ArrowLeft />{uiMessages.ui_back_to_manuscript({}, { locale })}</Button> : <Button variant="ghost" disabled={pending} onClick={() => setOpen(false)}>{uiMessages.ui_back_to_workbench({}, { locale })}</Button>}
        {!preview ? <span className="mr-auto text-xs text-muted-foreground">{uiMessages.ui_viewing_history_does_not_change_current_text({}, { locale })}</span> : null}
        {!preview && chosen?.kind === 'commit' ? <Button variant="outline" disabled={busy || pending || ambiguous || !chosenRun || checks.query.isError || detail.isError} onClick={() => void refreshPreview('redo_step')}><RotateCcw />{uiMessages.ui_redo_this_step({}, { locale })}</Button> : null}
        <Button variant={preview ? 'outline' : 'default'} disabled={busy || pending || ambiguous || !chosen || !chosenRun || checks.query.isError || detail.isError} onClick={() => void refreshPreview(preview ? mode : 'continue')}>{history.preview.isPending ? <Loader2 className="motion-safe:animate-spin" /> : !preview ? <ArrowRight /> : null}{preview ? uiMessages.ui_refresh_restore_preview({}, { locale }) : uiMessages.ui_continue_from_this_result({}, { locale })}</Button>
        {ambiguous ? <Button disabled={busy || pending} onClick={() => void restore(true)}>{uiMessages.ui_retry_last_restore_request({}, { locale })}</Button> : preview ? <Button disabled={busy || pending || !preview.canRestore || Boolean(stale) || Boolean(manual && !acknowledged)} onClick={() => void restore()}>{pending ? uiMessages.ui_working({}, { locale }) : mode === 'redo_step' ? uiMessages.ui_restore_before_this_step({}, { locale }) : uiMessages.ui_restore_and_continue({}, { locale })}</Button> : null}</footer>
    </DialogContent></Dialog>
  </>
}
