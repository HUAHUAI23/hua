import { useState } from 'react'
import type { ScriptDocument } from '@mina/contracts/modules/screenwriting'
import { StageActionBar } from '../../features/screenwriting/components/StageActionBar'
import { DocumentPanel } from '../../features/screenwriting/components/DocumentPanel'
import { ScriptIntegrityPanel } from '../../features/screenwriting/components/ScriptIntegrityPanel'
import { ScriptReviewDialog, type ScriptReviewTarget } from '../../features/screenwriting/components/ScriptReviewDialog'
import { useScriptChecks, useScriptStageActions } from '../../features/screenwriting/hooks/use-screenwriting'
import { canSubmitCheckpoint, checkpointConfirmationExplanation, submitCheckpointConfirmation } from '../../features/screenwriting/domain/checkpoint-confirmation'
import { SessionPanel } from '../../features/screenwriting/components/SessionPanel'
import { StageSplit } from '../../features/series-studio/components/StageSplit'
import { validationMessages } from './validation-fixture'
import { summarizeScriptDocument } from '../../features/screenwriting/domain/script-refresh'

const noop = () => {}
export function CheckpointHarness({ document, showSession = false }: { document: ScriptDocument; showSession?: boolean }) {
  const checks = useScriptChecks('script-editor', 1, true), actions = useScriptStageActions('script-editor', 1)
  const [draftBusy, setDraftBusy] = useState(false), [confirming, setConfirming] = useState(false), [error, setError] = useState('')
  const [target, setTarget] = useState<ScriptReviewTarget>()
  const [confirmed, setConfirmed] = useState(false)
  const review = (proposalId = 'proposal-editor') => setTarget({ documentId: document.id, proposalId })
  const confirm = async () => {
    setConfirming(true)
    try { setConfirmed(await submitCheckpointConfirmation(checks.query.data, {
      revalidate: (run) => checks.revalidate.mutateAsync({ requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision! }),
      confirm: (run) => actions.advance.mutateAsync({ decision: 'confirm', requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision!, expectedPendingStepRunId: run.pendingStepRunId! }),
    })) } catch (error) { setError(String(error)) }
    finally { setConfirming(false) }
  }
  const editor = <div data-testid="document-panel" className="h-full min-w-0"><DocumentPanel document={document} proposalId="proposal-editor" allowDocumentEdit={!confirming} episodes={[]} expanded={false}
        onClose={noop} onToggleExpanded={noop} onOpenReview={() => review()} onDraftBusyChange={setDraftBusy} />
    </div>
  return <main className="flex h-screen flex-col">
    <div className="min-h-0 min-w-0 flex-1">
      {showSession ? <StageSplit id="validation-layout" aside={editor}>
        <div data-testid="session-panel" className="h-full min-w-0"><SessionPanel documents={[]} episodes={[]} messages={validationMessages}
          onOpenArtifact={noop} onSend={noop} scriptId="script-editor" status="awaiting_checkpoint" /></div>
      </StageSplit> : editor}
    </div>
    <StageActionBar attempt={0} busy={draftBusy || confirming} canConfirm={canSubmitCheckpoint(checks.query.data)} checkBeforeConfirm={checks.query.data?.stale === true}
      pauseExplanation={checkpointConfirmationExplanation(checks.query.data, 'en')} errorText={error}
      canExport={false} canHandoff={false} confirmTarget="next_step" currentStepTitle="Audience" nextStepTitle="Archetype" documentOpen
      episodeCount="10" hasBlockingViolations={false} onConfirm={() => void confirm()} onEpisodeCount={noop} onExport={noop} onGate={noop} onReopen={noop} onRun={noop} onRetry={noop} onHandoff={noop}
      running={false} stageTitle="Synopsis" status="awaiting_checkpoint" step={1} totalSteps={5}
      tools={<><ScriptIntegrityPanel locale="en" checks={checks} busy={confirming || draftBusy} onLocate={noop} />
        <button onClick={() => review()}>Current output</button><button onClick={() => review('proposal-history')}>Historical output</button></>} />
    <ScriptReviewDialog document={summarizeScriptDocument(document)} target={target} onOpenChange={(open) => { if (!open) setTarget(undefined) }} episodes={[]}
      {...(checks.query.data?.stageRun ? { run: checks.query.data.stageRun } : {})} busy={confirming || draftBusy} />
    <output data-testid="confirmed" className="hidden">{String(confirmed)}</output>
  </main>
}
