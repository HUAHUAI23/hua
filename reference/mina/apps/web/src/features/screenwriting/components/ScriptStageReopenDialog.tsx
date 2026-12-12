import * as uiMessages from '@mina/i18n/messages'
import { useCallback,useEffect,useRef,useState } from 'react'
import type { PreviewReopenScriptStageInput,ReopenScriptStageInput,ScriptReopenPreview,ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from '@mina/ui/components/dialog'
import { useI18n } from '../../../app/i18n-provider'
import { ApiClientError,getErrorMessage } from '../../../lib/http'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { screenwritingClient } from '../api/screenwriting.client'

export function ScriptStageReopenDialog({ scriptId, run, target, execute, onClose, onReopened }: {
  scriptId: string; run: ScriptStageRun; target: Pick<PreviewReopenScriptStageInput, 'toStep' | 'episodeNumber' | 'notes'>;
  execute(input: ReopenScriptStageInput): Promise<{ item: ScriptStageRun }>;
  onClose(completed?: boolean): void; onReopened(run: ScriptStageRun, continueGeneration: boolean): void
}) {
  const { locale, messages: m } = useI18n()
  const [initial] = useState<PreviewReopenScriptStageInput>(() => ({ ...target, requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision!, expectedPendingStepRunId: run.pendingStepRunId ?? null }))
  const [preview, setPreview] = useState<ScriptReopenPreview>(), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(), [acknowledged, setAcknowledged] = useState(false)
  const request = useRef<ReopenScriptStageInput | undefined>(undefined)
  const ambiguous = Boolean(request.current && error && (!(error instanceof ApiClientError) || error.status >= 500))
  const stale = Boolean(preview && (preview.expectedStateRevision !== run.stateRevision || preview.expectedPendingStepRunId !== (run.pendingStepRunId ?? null)))
    || (error instanceof ApiClientError && ['SCRIPT_REOPEN_PREVIEW_STALE', 'SCRIPT_STAGE_STATE_CONFLICT'].includes(error.code))
  const load = useCallback(async (input: PreviewReopenScriptStageInput) => {
    setLoading(true); setAcknowledged(false); setError(undefined); request.current = undefined
    try { setPreview(await screenwritingClient.stages.previewReopen(scriptId, run.stage, input)) }
    catch (error) { setError(error); setPreview(undefined) }
    finally { setLoading(false) }
  }, [scriptId, run.stage])
  useEffect(() => { void load(initial) }, [initial, load])
  const reopen = async (retry = false) => {
    if (!retry && preview) request.current = { ...target, requestId: crypto.randomUUID(), expectedStateRevision: preview.expectedStateRevision,
      expectedPendingStepRunId: preview.expectedPendingStepRunId, previewFingerprint: preview.fingerprint }
    if (!request.current) return
    setSaving(true); setError(undefined)
    try { const result = await execute(request.current); onReopened(result.item, !retry && Boolean(target.notes)); onClose(true) }
    catch (error) { setError(error) }
    finally { setSaving(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}><DialogContent className="flex max-h-[90dvh] w-[min(52rem,95vw)] max-w-none! flex-col overflow-hidden">
    <DialogHeader><DialogTitle>{uiMessages.ui_review_reopening_impact({}, { locale })}</DialogTitle>
      <DialogDescription>{uiMessages.ui_review_the_rerun_range_and_the_drafts_and_plans({}, { locale })}</DialogDescription></DialogHeader>
    <div className="grid min-h-0 gap-3 overflow-y-auto pr-1 text-sm">
      {loading ? <p role="status">{uiMessages.ui_calculating_affected_work({}, { locale })}</p> : null}
      {ambiguous ? <p role="alert">{uiMessages.ui_no_execution_result_was_received_retry_the_last_request({}, { locale })}</p>
        : stale ? <p role="alert" className="text-destructive">{uiMessages.ui_related_work_or_stage_state_changed_refresh_the_preview({}, { locale })}</p>
          : error ? <p role="alert" className="text-destructive">{getErrorMessage(error)}</p> : null}
      {preview ? <>
        <p className="font-medium">{uiMessages.ui_stage_resume_from_step({ value1: preview.stage, value2: preview.toStep }, { locale })}
          {preview.cursorFrom ? ` · ${uiMessages.ui_episodes({ value1: preview.cursorFrom, value2: preview.cursorTo }, { locale })}` : ''}</p>
        {run.status === 'needs_rebase' && preview.cursorFrom ? <p>{uiMessages.ui_upstream_work_changed_this_stage_restarts_from_its_first({}, { locale })}</p> : null}
        <p>{uiMessages.ui_the_following_documents_keep_their_current_content_continuing_execution({}, { locale })}</p>
        <details><summary className="cursor-pointer">{uiMessages.ui_related_documents({ value1: preview.documents.length }, { locale })}</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{preview.documents.map((item) => <li key={item.id}>{item.title} · v{item.version}{item.toVersion ? ` → v${item.toVersion}` : ''}</li>)}</ul></details>
        <details><summary className="cursor-pointer">{uiMessages.ui_retired_execution_records({ value1: preview.steps.length }, { locale })}</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{preview.steps.map((item) => <li key={item.id}>{item.cursorFrom ? uiMessages.ui_episodes_2({ value1: item.cursorFrom, value2: item.cursorTo }, { locale }) : ''}{uiMessages.ui_step_4({ value1: item.step }, { locale })}</li>)}</ul></details>
        <details open={preview.drafts.length > 0}><summary className="cursor-pointer">{uiMessages.ui_drafts_to_discard({ value1: preview.drafts.length }, { locale })}</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{preview.drafts.map((item) => <li key={item.id}>{item.title}</li>)}</ul></details>
        <p>{preview.downstreamStages.length ? m.script_downstream_marked_stale({ stages: preview.downstreamStages.join(locale === 'zh-Hans' ? '、' : ', ') }) : uiMessages.ui_no_other_stages_require_review({}, { locale })}</p>
        {preview.documents.filter((item) => item.before !== undefined && item.after !== undefined).map((item) => <DocumentDiffViewer key={item.id}
          diff={computeDocumentDiff({ before: item.before!, after: item.after!, fromVersion: item.version, toVersion: item.version + 1 })} beforeContent={item.before!} afterContent={item.after!} />)}
        <label className="flex items-start gap-2"><Checkbox checked={acknowledged} disabled={loading || saving || ambiguous} onCheckedChange={(value) => setAcknowledged(value === true)} />
          {uiMessages.ui_i_reviewed_the_affected_work_and_agree_to_reopen({}, { locale })}</label>
      </> : null}
    </div>
    <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
      <Button variant="ghost" disabled={saving} onClick={() => onClose()}>{uiMessages.storage_cancel({}, { locale })}</Button>
      {!ambiguous && (stale || error) ? <Button variant="outline" disabled={loading || saving} onClick={() => void load({ ...target, requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision!, expectedPendingStepRunId: run.pendingStepRunId ?? null })}>{uiMessages.ui_refresh_preview({}, { locale })}</Button> : null}
      <Button disabled={saving || loading || (!ambiguous && (!preview || !acknowledged || stale || Boolean(error)))} onClick={() => void reopen(ambiguous)}>
        {ambiguous ? uiMessages.ui_retry_last_reopen_request({}, { locale }) : target.notes ? uiMessages.ui_reopen_and_revise_from_feedback({}, { locale }) : uiMessages.ui_reopen_stage({}, { locale })}</Button>
    </div>
  </DialogContent></Dialog>
}
