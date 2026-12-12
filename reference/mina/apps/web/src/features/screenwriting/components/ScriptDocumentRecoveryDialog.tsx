import * as uiMessages from '@mina/i18n/messages'
import { SelectField } from '@mina/ui/components/select-field'
import { useMemo,useRef,useState } from 'react'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import type { AdvanceScriptStageInput,ScriptDocument,ScriptDocumentSummary,ScriptDocumentVersion,ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from '@mina/ui/components/dialog'
import { useI18n } from '../../../app/i18n-provider'
import { ApiClientError,getErrorMessage } from '../../../lib/http'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { useScriptDocumentBody,useScriptStageActions } from '../hooks/use-screenwriting'

type RecoveryDialogProps<D> = {
  document: D; version: ScriptDocumentVersion; run: ScriptStageRun; steps: Array<{ id?: string | undefined; no: number; title: string }>;
  onClose(): void; onRestored(run: ScriptStageRun): void
}

/** Lists carry summaries: the baseline body is read for the listed version before the comparison opens. */
export function ScriptDocumentRecoveryDialog({ document, ...props }: RecoveryDialogProps<ScriptDocumentSummary>) {
  const body = useScriptDocumentBody(document)
  const full = body.data?.id === document.id ? body.data : undefined
  return full ? <RecoveryDialog document={full} {...props} /> : null
}

function RecoveryDialog({ document, version, run, steps, onClose, onRestored }: RecoveryDialogProps<ScriptDocument>) {
  const { locale } = useI18n()
  const actions = useScriptStageActions(document.scriptId, run.stage)
  const owner = document.ownerStepId ? steps.find(item => item.id === document.ownerStepId) : undefined
  const [baseline, setBaseline] = useState({ document, run }), [step, setStep] = useState(owner?.no ?? run.step), [acknowledged, setAcknowledged] = useState(false)
  const request = useRef<AdvanceScriptStageInput | undefined>(undefined)
  const stale = baseline.document.version !== document.version || baseline.run.stateRevision !== run.stateRevision
  const ambiguous = Boolean(request.current && actions.advance.error && (!(actions.advance.error instanceof ApiClientError) || actions.advance.error.status >= 500))
  const diff = useMemo(() => computeDocumentDiff({ before: baseline.document.content, after: version.content,
    fromVersion: baseline.document.version, toVersion: baseline.document.version + 1 }), [baseline.document, version.content])
  const restore = async (retry = false) => {
    if (!retry) request.current = { requestId: crypto.randomUUID(), expectedStateRevision: baseline.run.stateRevision!, expectedPendingStepRunId: baseline.run.pendingStepRunId ?? null,
      decision: 'rollback', documentId: document.id, expectedDocumentVersion: baseline.document.version, toVersion: version.version, toStep: step }
    if (!request.current) return
    try { const result = await actions.advance.mutateAsync(request.current); onRestored(result.item); onClose() } catch { /* Keep the exact request for an ambiguous network result. */ }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !actions.advance.isPending) onClose() }}><DialogContent className="flex max-h-[90dvh] w-[min(64rem,95vw)] max-w-none! flex-col overflow-hidden">
    <DialogHeader><DialogTitle>{uiMessages.ui_restore_this_document_and_rerun({}, { locale })}</DialogTitle>
      <DialogDescription>{owner ? uiMessages.ui_restore_this_step_s_text_to_v_and_return({ value1: version.version, value2: owner.title }, { locale }) : uiMessages.ui_restore_to_the_content_of_v_keeping_history_choose({ value1: document.title, value2: version.version }, { locale })}</DialogDescription></DialogHeader>
    <div className="grid min-h-0 gap-3 overflow-y-auto pr-1">
      <p className="text-sm">{uiMessages.ui_this_restores_this_document_rerun_steps_their_pending_drafts({}, { locale })}</p>
      {document.docType === 'episode_plan' ? <p className="text-sm">{uiMessages.ui_episode_titles_synopses_and_other_episode_details_will_also({}, { locale })}</p> : null}
      {ambiguous ? <p role="alert" className="text-sm">{uiMessages.ui_no_result_was_received_retry_the_last_request_to({}, { locale })}</p>
        : stale || (actions.advance.error instanceof ApiClientError && ['SCRIPT_STAGE_STATE_CONFLICT', 'SCRIPT_DOCUMENT_VERSION_CONFLICT'].includes(actions.advance.error.code)) ? <p role="alert" className="text-sm text-destructive">{uiMessages.ui_the_document_or_stage_changed_refresh_the_preview_and({}, { locale })}</p>
          : actions.advance.error ? <p role="alert" className="text-sm text-destructive">{actions.advance.error instanceof ApiClientError && actions.advance.error.code === 'SCRIPT_STAGE_REOPEN_TARGET_INVALID'
            ? uiMessages.ui_the_version_belongs_to_another_stage_or_episode_range({}, { locale })
            : getErrorMessage(actions.advance.error)}</p> : null}
      {owner ? <p className="text-sm font-medium">{uiMessages.ui_return_to_step({ value1: owner.no, value2: owner.title }, { locale })}</p> : <label className="grid gap-1 text-sm">{uiMessages.ui_resume_generation_from({}, { locale })}
        <SelectField
          className="min-w-0 rounded border border-border bg-background p-2"
          value={String(step)}
          disabled={actions.advance.isPending || ambiguous}
          onValueChange={(nextValue) => { setStep(Number(nextValue)); setAcknowledged(false) }}
          aria-label={uiMessages.ui_resume_generation_from({}, { locale })}
          options={[...steps.filter((item) => item.no <= baseline.run.step).map((item) => ({ value: String(item.no), label: <>{item.no}. {item.title}</> }))]}
        /></label>}
      <DocumentDiffViewer diff={diff} beforeContent={baseline.document.content} afterContent={version.content} />
      <label className="flex items-start gap-2 text-sm"><Checkbox checked={acknowledged} disabled={actions.advance.isPending || ambiguous} onCheckedChange={(value) => setAcknowledged(value === true)} />
        {uiMessages.ui_i_reviewed_the_changes_and_agree_to_replace_the({}, { locale })}</label>
    </div>
    <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3"><Button variant="ghost" disabled={actions.advance.isPending} onClick={onClose}>{uiMessages.storage_cancel({}, { locale })}</Button>
      {stale ? <Button variant="outline" disabled={actions.advance.isPending} onClick={() => { setBaseline({ document, run }); setStep(Math.min(step, run.step)); setAcknowledged(false); request.current = undefined; actions.advance.reset() }}>{uiMessages.ui_refresh_preview({}, { locale })}</Button> : null}
      <Button disabled={actions.advance.isPending || (!ambiguous && (!acknowledged || stale || !['awaiting_checkpoint', 'blocked'].includes(run.status)))} onClick={() => void restore(ambiguous)}>
        {ambiguous ? uiMessages.ui_retry_last_restore_request({}, { locale }) : uiMessages.ui_restore_document_and_return_to_selected_step({}, { locale })}</Button></div>
  </DialogContent></Dialog>
}
