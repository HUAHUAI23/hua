import * as uiMessages from '@mina/i18n/messages'
import { useEffect, useRef, useState } from 'react'
import type { ScriptCheckpointSummary, ScriptOverview, ScriptRollbackPreview, ScriptRollbackRequest, ScriptSessionMessage, ScriptStageRun, ScriptStepRun } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { RadioGroup, RadioGroupItem } from '@mina/ui/components/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { ArrowRight, FileText, Loader2, RotateCcw } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'
import { useI18n,useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { screenwritingClient } from '../api/screenwriting.client'
import { rollbackConflictText } from '../domain/rollback-presentation'

export function ScriptMessageReplayDialog({ scriptId, run, message, stepRun, stage, onClose, onRestored }: {
  scriptId: string; run: ScriptStageRun; message?: ScriptSessionMessage; stepRun?: ScriptStepRun
  stage?: ScriptOverview['stages'][number] | undefined
  onClose(): void; onRestored(run: ScriptStageRun): void
}) {
  const zh = useI18n().locale === 'zh-Hans'
  const m = useMessages()
  const [preview, setPreview] = useState<ScriptRollbackPreview>()
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(), [acknowledged, setAcknowledged] = useState(false)
  const request = useRef<ScriptRollbackRequest | undefined>(undefined)
  const [choices, setChoices] = useState<ScriptCheckpointSummary[]>([])
  const [selected, setSelected] = useState<ScriptCheckpointSummary>()
  const [nextCursor, setNextCursor] = useState<string>()
  const loadId = useRef(0)
  const stepName = (number: number) => stage?.steps.find(item => item.no === number)?.title ?? choices.find(item => item.label?.step === number)?.label?.stepTitle
  const ambiguous = Boolean(request.current && error && (!(error instanceof ApiClientError) || error.status >= 500))
  const load = async (selection?: ScriptCheckpointSummary) => {
    const id = ++loadId.current
    setLoading(true); setError(undefined); setPreview(undefined); setAcknowledged(false); request.current = undefined
    try {
      const scope = message?.body.type === 'text' ? message.body.inputScope : undefined
      let checkpointId = scope?.checkpointId ?? selection?.id
      if (!checkpointId && stepRun?.id) {
        const matches = await screenwritingClient.stages.checkpoints(scriptId, run.stage, { stepRunId: stepRun.id, limit: 1 })
        if (id !== loadId.current) return
        checkpointId = matches.items.find(item => item.kind === 'commit')?.id
      }
      if (!checkpointId) {
        const history = await screenwritingClient.stages.checkpoints(scriptId, run.stage)
        if (id !== loadId.current) return
        setChoices(history.items.filter(item => item.kind === 'baseline' || item.kind === 'commit'))
        setNextCursor(history.nextCursor)
        if (!history.items.some(item => item.kind === 'baseline' || item.kind === 'commit') && !history.nextCursor) throw new Error(uiMessages.ui_no_starting_checkpoint_is_available_to_resend_this_message({}, { locale: zh ? "zh-Hans" : "en" }))
        return
      }
      const checks = await screenwritingClient.stages.checks(scriptId, run.stage)
      if (id !== loadId.current) return
      const result = await screenwritingClient.stages.previewRollback(scriptId, run.stage, { requestId: crypto.randomUUID(), checkpointId: checkpointId!,
        expectedStateRevision: checks.stageRun!.stateRevision!, scope: 'history', mode: scope?.checkpointId || selection?.kind === 'baseline' ? 'continue' : 'redo_step' })
      if (id === loadId.current) setPreview(result)
    } catch (error) { if (id === loadId.current) { setError(error); setPreview(undefined) } }
    finally { if (id === loadId.current) setLoading(false) }
  }
  useEffect(() => { void load(); return () => { loadId.current++ } }, [])
  const loadMore = async () => {
    if (!nextCursor || loading) return
    const id = loadId.current
    setLoading(true)
    try {
      const history = await screenwritingClient.stages.checkpoints(scriptId, run.stage, { cursor: nextCursor })
      if (id !== loadId.current) return
      setChoices(current => [...current, ...history.items.filter(item => item.kind === 'baseline' || item.kind === 'commit')])
      setNextCursor(history.nextCursor)
    } catch (error) { if (id === loadId.current) setError(error) }
    finally { if (id === loadId.current) setLoading(false) }
  }
  const restore = async () => {
    if (!preview) return
    request.current ??= { requestId: crypto.randomUUID(), previewToken: preview.previewToken,
      expectedStateRevision: preview.expectedStateRevision, acknowledgeManualChanges: acknowledged }
    setSaving(true); setError(undefined)
    try { const result = await screenwritingClient.stages.rollback(scriptId, run.stage, request.current); onRestored(result.stageRun) }
    catch (error) { setError(error) }
    finally { setSaving(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}><DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
    <DialogHeader className="flex-none border-b border-border px-5 py-4 pr-12 text-left"><DialogTitle>{uiMessages.ui_resend_message({}, { locale: zh ? "zh-Hans" : "en" })}</DialogTitle>
      <DialogDescription>{uiMessages.ui_restore_a_starting_manuscript_then_generate_again_with_this({}, { locale: zh ? "zh-Hans" : "en" })}</DialogDescription>
    </DialogHeader>
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5 text-sm">
      {choices.length || nextCursor ? <section className="space-y-2">
        <h3 className="font-medium">{uiMessages.ui_where_to_restart({}, { locale: zh ? "zh-Hans" : "en" })}</h3>
        <p className="text-xs leading-5 text-muted-foreground">{uiMessages.ui_the_exact_starting_point_for_this_generation_is_unavailable({}, { locale: zh ? "zh-Hans" : "en" })}</p>
        <RadioGroup aria-label={uiMessages.ui_choose_where_to_resend({}, { locale: zh ? "zh-Hans" : "en" })} value={selected?.id ?? ''} disabled={saving || ambiguous} className="max-h-56 gap-1 overflow-y-auto overscroll-contain" onValueChange={value => {
          const source = choices.find(item => item.id === value)
          setSelected(source); if (source) void load(source)
        }}>
          {choices.map(item => <label key={item.id} className={cn('flex cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 hover:bg-accent', selected?.id === item.id && 'bg-accent', (saving || ambiguous) && 'pointer-events-none opacity-50')}>
            <RadioGroupItem className="mt-0.5" value={item.id} aria-label={item.kind === 'baseline' ? uiMessages.ui_stage_baseline({}, { locale: zh ? "zh-Hans" : "en" }) : item.label ? uiMessages.ui_before_step({ value1: item.label.step, value2: item.label.stepTitle }, { locale: zh ? "zh-Hans" : "en" }) : uiMessages.ui_before_confirmation({ value1: item.sequence }, { locale: zh ? "zh-Hans" : "en" })} />
            <span className="min-w-0 flex-1"><span className="block break-words font-medium">{item.kind === 'baseline' ? uiMessages.ui_stage_baseline({}, { locale: zh ? "zh-Hans" : "en" }) : item.label ? uiMessages.ui_step({ value1: item.label.step, value2: item.label.stepTitle }, { locale: zh ? "zh-Hans" : "en" }) : uiMessages.ui_confirmation({ value1: item.sequence }, { locale: zh ? "zh-Hans" : "en" })}</span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">{item.kind === 'baseline' ? uiMessages.ui_use_the_manuscript_at_stage_start({}, { locale: zh ? "zh-Hans" : "en" }) : uiMessages.ui_use_the_manuscript_before_this_step({}, { locale: zh ? "zh-Hans" : "en" })} · {new Date(item.createdAt).toLocaleString(zh ? 'zh-CN' : 'en')}</span>
            </span>
          </label>)}
        </RadioGroup>
        {nextCursor ? <Button variant="ghost" disabled={loading || saving || ambiguous} onClick={() => void loadMore()}>{m.screenwriting_history_load_more()}</Button> : null}
      </section> : null}
      {loading ? <p role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" />{uiMessages.ui_checking_manuscripts_and_steps({}, { locale: zh ? "zh-Hans" : "en" })}</p> : null}
      {error ? <p role="alert" className="text-destructive">{ambiguous ? uiMessages.ui_no_restore_result_was_received_retry_the_same_request({}, { locale: zh ? "zh-Hans" : "en" }) : getErrorMessage(error)}</p> : null}
      {preview ? <>
        <section className="space-y-2 border-t border-border pt-4">
          <h3 className="flex items-center gap-2 font-medium"><RotateCcw className="size-4" />{uiMessages.ui_generation_resumes_at({}, { locale: zh ? "zh-Hans" : "en" })}</h3>
          <p>{stage?.title ?? selected?.label?.stageTitle ?? uiMessages.ui_stage({ value1: run.stage }, { locale: zh ? "zh-Hans" : "en" })} · {uiMessages.ui_step_2({ value1: preview.resumeState.step }, { locale: zh ? "zh-Hans" : "en" })}{stepName(preview.resumeState.step) ? ` · ${stepName(preview.resumeState.step)}` : ''}</p>
        </section>
        <section className="space-y-2"><h3 className="font-medium">{uiMessages.ui_current_manuscripts_to_replace({}, { locale: zh ? "zh-Hans" : "en" })}</h3>
          {!preview.documents.length ? <p className="text-xs text-muted-foreground">{uiMessages.ui_saved_manuscript_text_stays_unchanged({}, { locale: zh ? "zh-Hans" : "en" })}</p> : null}
          <ul className="divide-y divide-border">{preview.documents.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2 py-2"><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 break-words">{item.title}</span><span className="flex items-center gap-1 text-xs text-muted-foreground">v{item.fromVersion}<ArrowRight className="size-3" />{item.toVersion ? `v${item.toVersion}` : uiMessages.ui_remove_from_current_draft({}, { locale: zh ? "zh-Hans" : "en" })}</span>{item.manualChanges ? <span className="text-xs text-warning">{uiMessages.ui_manual_edits({}, { locale: zh ? "zh-Hans" : "en" })}</span> : null}</li>)}</ul>
          {preview.drafts.length ? <p className="text-xs leading-5 text-muted-foreground">{uiMessages.ui_retire_pending_drafts({}, { locale: zh ? "zh-Hans" : "en" })}{preview.drafts.map(item => item.title).join('、')}</p> : null}
        </section>
        {preview.downstreamStages.length ? <p>{m.script_downstream_marked_stale({ stages: preview.downstreamStages.join(zh ? '、' : ', ') })}</p> : null}
        {preview.conflicts.map((item, index) => <p key={index} role="alert" className="text-destructive">{rollbackConflictText(item, zh ? 'zh-Hans' : 'en')}</p>)}
        <label className="flex items-start gap-2 border-t border-border pt-4 text-sm leading-5"><Checkbox className="mt-0.5" checked={acknowledged} disabled={saving || ambiguous || !preview.canRestore} onCheckedChange={value => setAcknowledged(value === true)} />{uiMessages.ui_replace_these_current_manuscripts_and_generate_again({}, { locale: zh ? "zh-Hans" : "en" })}</label>
      </> : null}
    </div>
    <footer className="flex flex-none flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
      <Button variant="ghost" disabled={saving} onClick={onClose}>{uiMessages.storage_cancel({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
      {error && !ambiguous ? <Button variant="outline" disabled={loading || saving} onClick={() => void load(selected)}>{uiMessages.ui_refresh_preview({}, { locale: zh ? "zh-Hans" : "en" })}</Button> : null}
      <Button disabled={loading || saving || (!ambiguous && (!preview?.canRestore || !acknowledged || Boolean(error)))} onClick={() => void restore()}>{ambiguous ? uiMessages.ui_retry_restore_request({}, { locale: zh ? "zh-Hans" : "en" }) : uiMessages.ui_restore_and_resend({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
    </footer>
  </DialogContent></Dialog>
}
