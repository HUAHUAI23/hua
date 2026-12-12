import type { ScriptStageRun,ScriptDocumentProposal } from '@mina/contracts/modules/screenwriting'
import type { ScreenwritingRuntimeRepository } from './runtime.repository'
import type { ScriptDocumentsService } from './services/script-documents.service'
import { finishScriptStep } from './engine/stage-machine'
import { scriptChecksAsViolations } from './validation/runtime'

export interface ScriptCandidateMaterializationInput {
  accountId: string; scriptId: string; stage: number; roundId: string; recover: boolean; timestamp: string
  expectedStateRevision?: number
}
export interface ScriptCandidateMaterializer {
  materialize(input: ScriptCandidateMaterializationInput): Promise<ScriptStageRun>
}
export interface ScriptCandidateScope { runtime: ScreenwritingRuntimeRepository; documents: ScriptDocumentsService }

/** All effects below run within one database transaction in production. The
 * round's saved generation, rather than current document contents, is the
 * source of proposal bytes. Once proposals exist the round drops that copy.
 * No model or credential lookup belongs here. */
export async function materializeScriptCandidate(input: ScriptCandidateMaterializationInput, scope: ScriptCandidateScope): Promise<ScriptStageRun> {
  const { runtime, documents } = scope
  const stage = await runtime.findStageRun(input.accountId, input.scriptId, input.stage)
  if (!stage || stage.generationRoundId !== input.roundId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
  const state = await runtime.validation.read(input.accountId, stage.id), round = state.round!
  const candidate = round?.candidate, generation = round?.lastGeneration
  if (!candidate || !generation) throw new Error('SCRIPT_GENERATION_CANDIDATE_MISSING')
  if (candidate.status === 'proposed') return stage
  if (input.expectedStateRevision !== undefined && stage.stateRevision !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
  const validation = await runtime.validation.findRun(input.accountId, candidate.validationRunId)
  const owner = validation?.stepRunId ? await runtime.findStepRun(input.accountId, input.scriptId, validation.stepRunId) : undefined
  if (!validation || validation.stageRunId !== stage.id || !owner || owner.generationRoundId !== round.id || owner.status === 'superseded'
    || owner.step !== stage.step || (owner.cursorFrom ?? 0) !== (stage.cursorFrom ?? 0) || (owner.cursorTo ?? 0) !== (stage.cursorTo ?? 0)
    || !['running', 'awaiting_checkpoint', 'blocked'].includes(stage.status)) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
  const definition = stage.playbookSnapshot?.stages.find(item => item.stage === stage.stage)
  if (definition) {
    const step = definition.steps.find(item => item.no === owner.step)
    for (const target of candidate.targets) {
      const document = await documents.get(input.accountId, target.documentId)
      if (document.scriptId !== input.scriptId || document.ownerStage !== stage.stage
        || !step?.writes.some(write => write.ownerStepId === document.ownerStepId && write.docType === document.docType && write.sectionId === target.sectionId)
        || document.docType !== target.docType || document.episodeId !== target.episodeId) {
        throw new Error('SCRIPT_STEP_OUTPUT_MISMATCH:ownership')
      }
    }
  }
  if (input.recover) {
    const latest = round.lastStepRunId ? await runtime.findStepRun(input.accountId, input.scriptId, round.lastStepRunId) : undefined
    if (owner.status === 'running' || latest?.status === 'running') throw new Error('SCRIPT_STEP_ALREADY_RUNNING')
    if (stage.pendingStepRunId && stage.pendingStepRunId !== owner.id) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    // This is only a temporary transaction-local status so document ownership
    // checks also apply during recovery. It is never an execution lease.
    await runtime.updateStepRun({ accountId: input.accountId, stepRunId: owner.id, status: 'running', finishedAt: input.timestamp })
  } else if (owner.status !== 'running' || round.lastStepRunId !== owner.id || validation.configId !== round.configId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
  const violations = scriptChecksAsViolations(validation.results, state.config!.snapshot)
  const machine = finishScriptStep({ decision: validation.decision, checkpoint: candidate.checkpoint, pendingStepRunId: owner.id, violations,
    state: { stage: stage.stage as 1 | 2 | 3 | 4, step: stage.step, attempt: owner.attempt, status: 'running', violations: [],
      ...(stage.cursorFrom ? { cursorFrom: stage.cursorFrom } : {}), ...(stage.cursorTo ? { cursorTo: stage.cursorTo } : {}) } })
  if (input.recover) {
    machine.status = 'awaiting_checkpoint'; machine.attempt = Math.max(stage.attempt, owner.attempt)
  }
  const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
  const event = (type: 'step.validated' | 'step.proposed' | 'step.blocked', payload: Record<string, unknown>) =>
    runtime.appendEvent({ accountId: input.accountId, scriptId: input.scriptId, id: id('script_event'), type,
      timestamp: input.timestamp, payload: { ...payload, stepRunId: owner.id } })
  const message = (value: Pick<Parameters<ScreenwritingRuntimeRepository['appendMessage']>[0], 'body' | 'kind'>) =>
    stage.sessionId ? runtime.appendMessage({ ...value, accountId: input.accountId, sessionId: stage.sessionId,
      stepRunId: owner.id, role: 'agent', id: id('script_message'), timestamp: input.timestamp }) : Promise.resolve()
  await event('step.validated', { violationCount: violations.length, blockCount: violations.filter((item) => item.severity === 'block').length,
    warningCount: violations.filter((item) => item.severity === 'warn').length,
    contractKeys: [...new Set(validation.results.flatMap((item) => item.contractKey ? [item.contractKey] : []))] })
  {
    const proposals: ScriptDocumentProposal[] = []
    for (const documentId of new Set(candidate.targets.map((target) => target.documentId))) {
      const document = validation.inputSnapshot.documents.find((item) => item.id === documentId)
      const targets = candidate.targets.filter((item) => item.documentId === documentId)
      // Runs recorded before bodies left the snapshot keep it there; newer ones use the round's patch.
      const content = document?.content ?? generation.patches.find(patch => targets.some(target => target.docType === patch.docType
        && target.sectionId === patch.sectionId && (target.episodeNumber ?? 0) === (patch.episodeNumber ?? 0)))?.replacement
      if (!document || content === undefined) throw new Error('SCRIPT_GENERATION_CANDIDATE_MISSING')
      proposals.push(await documents.proposeCandidate({ accountId: input.accountId, stepRunId: owner.id, documentId,
        basisRefs: candidate.basisRefs?.[documentId],
        comparisonBaseContent: candidate.comparisonBases?.[documentId],
        baseVersion: document.revision, content, timestamp: input.timestamp,
        ...(targets.length === 1 ? { sectionId: targets[0]!.sectionId } : {}) }))
    }
    await runtime.recordStepOutputs({ accountId: input.accountId, stepRunId: owner.id, timestamp: input.timestamp,
      outputs: candidate.targets.map((target) => ({ documentId: target.documentId, sectionId: target.sectionId, mode: target.mode,
        id: id('script_step_output'), proposalId: proposals.find((item) => item.documentId === target.documentId)!.id,
        ...(target.episodeId ? { episodeId: target.episodeId } : {}) })) })
    await message({ kind: 'step_report', body: { type: 'step_report', moduleKeys: owner.moduleKeys, ...generation.report, status: machine.status } })
    if (proposals.length) await message({ kind: 'proposal', body: { type: 'proposal', stepRunId: owner.id,
      proposalIds: proposals.map((item) => item.id), artifacts: proposals.map((proposal) => {
        const targets = candidate.targets.filter((item) => item.documentId === proposal.documentId), target = targets[0]!
        return { documentId: target.documentId, docType: target.docType, proposalId: proposal.id,
          sectionIds: targets.map((item) => item.sectionId), ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}) }
      }) } })
    if (violations.length) await message({ kind: 'violation', body: { type: 'violations', items: violations } })
    await event('step.proposed', { outputs: candidate.targets, proposalIds: proposals.map((item) => item.id), recovered: input.recover })
    if (machine.attempt >= 2 && violations.some((item) => item.severity === 'block')) await event('step.blocked', { violations })
    if (candidate.revisionBaseStepRunId && candidate.revisionBaseStepRunId !== owner.id) {
      const base = await runtime.findStepRun(input.accountId, input.scriptId, candidate.revisionBaseStepRunId)
      if (!base || base.stageRunId !== stage.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      for (const output of await runtime.listStepOutputs(input.accountId, base.id)) if (output.proposalId) {
        const proposal = await documents.getProposal(input.accountId, output.documentId, output.proposalId)
        if (proposal.status === 'pending' || proposal.status === 'conflict') await documents.rejectProposal(input.accountId, output.documentId, output.proposalId)
      }
      await runtime.updateStepOutputs({ accountId: input.accountId, stepRunId: base.id, status: 'rejected', timestamp: input.timestamp })
    }
  }
  const result = await runtime.updateStageRun({ accountId: input.accountId, scriptId: input.scriptId, stage: input.stage,
    includePlaybookSnapshot: false,
    expectedStateRevision: stage.stateRevision!, expectedGenerationRoundId: round.id, expectedExecutingStepRunId: owner.id,
    status: machine.status, attempt: machine.attempt, pendingStepRunId: owner.id, pauseReason: machine.pauseReason ?? null, timestamp: input.timestamp })
  if (!result) throw new Error('SCRIPT_STAGE_RUN_LOST')
  await runtime.updateStepRun({ accountId: input.accountId, stepRunId: owner.id, status: 'succeeded', finishedAt: input.timestamp,
    latencyMs: candidate.latencyMs, ...(candidate.modelId ? { modelId: candidate.modelId } : {}), violations, errorCode: '', errorMessage: '' })
  await runtime.validation.completeCandidate({ accountId: input.accountId, stageRunId: stage.id, roundId: round.id,
    validationRunId: candidate.validationRunId, status: 'proposed', timestamp: input.timestamp })
  return result
}
