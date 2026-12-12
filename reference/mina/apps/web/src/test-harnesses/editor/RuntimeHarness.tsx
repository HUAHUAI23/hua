import { useState } from 'react'
import type { ScriptDocument } from '@mina/contracts/modules/screenwriting'
import { DocumentPanel } from '../../features/screenwriting/components/DocumentPanel'
import { StageActionBar } from '../../features/screenwriting/components/StageActionBar'
import { useScriptChecks, useScriptOverview, useScriptStageActions, useScriptSteps } from '../../features/screenwriting/hooks/use-screenwriting'
import { canSubmitCheckpoint, submitCheckpointConfirmation } from '../../features/screenwriting/domain/checkpoint-confirmation'
import { canEditStageDocument } from '../../features/screenwriting/domain/document-editability'

const noop = () => {}
/** Real query/mutation hooks and production controls, with HTTP supplied by browser tests. */
export function RuntimeHarness({ document }: { document: ScriptDocument }) {
  const overview = useScriptOverview(document.scriptId)
  const checks = useScriptChecks(document.scriptId, 1, true)
  const steps = useScriptSteps(document.scriptId, 1)
  const actions = useScriptStageActions(document.scriptId, 1)
  const [draftBusy, setDraftBusy] = useState(false), [confirmed, setConfirmed] = useState(false)
  const status = overview.data?.stages[0]?.status ?? 'running'
  const running = actions.run.isPending || Boolean(steps.data?.some(step => step.status === 'running'))
  const confirm = async () => setConfirmed(await submitCheckpointConfirmation(checks.query.data, {
    revalidate: run => checks.revalidate.mutateAsync({ requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision! }),
    confirm: run => actions.advance.mutateAsync({ decision: 'confirm', requestId: crypto.randomUUID(), expectedStateRevision: run.stateRevision!, expectedPendingStepRunId: run.pendingStepRunId! }),
  }))
  return <main className="flex h-dvh flex-col">
    <div className="min-h-0 flex-1"><DocumentPanel document={document} episodes={[]} expanded={false}
      interactionLocked={running || !steps.isSuccess} allowDocumentEdit={canEditStageDocument({ status, working: running || !steps.isSuccess, transitioning: false })}
      onDraftBusyChange={setDraftBusy} onClose={noop} onOpenReview={noop} onToggleExpanded={noop} /></div>
    <StageActionBar attempt={0} busy={running || !steps.isSuccess || draftBusy} canConfirm={!checks.query.isError && canSubmitCheckpoint(checks.query.data)}
      checkBeforeConfirm={checks.query.data?.stale === true} canExport={false} canHandoff={false} confirmTarget="next_step"
      currentStepTitle="Audience" nextStepTitle="Archetype" documentOpen episodeCount="10" hasBlockingViolations={false}
      onConfirm={() => void confirm()} onRun={() => actions.run.mutate({ requestId: crypto.randomUUID(), expectedStateRevision: checks.query.data?.stageRun.stateRevision ?? 1 })}
      onEpisodeCount={noop} onExport={noop} onGate={noop} onReopen={noop} onRetry={noop} onHandoff={noop}
      running={running} stageTitle="Synopsis" status={status} step={1} totalSteps={5} />
    <output data-testid="confirmed" className="hidden">{String(confirmed)}</output>
  </main>
}
