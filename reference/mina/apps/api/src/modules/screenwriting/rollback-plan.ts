import { type ScriptCheckpointRecord,type ScriptRollbackPreview } from '@mina/contracts/modules/screenwriting'
import type { scriptDocuments,scriptDocumentVersions,scriptDocumentProposals,scriptEpisodes,scriptStageRuns,scriptStepRuns } from '../../db/schema'
import { checkHash } from './validation/core'
import { dependentStages } from './stage-invalidation'

/** Historical branch ownership remains even when its selectable payload expires. */
export type ScriptCheckpointTopology = Pick<ScriptCheckpointRecord, 'id' | 'parentId' | 'sequence' | 'kind' | 'ownedDocumentIds'>

export interface ScriptRollbackSources {
  stage: typeof scriptStageRuns.$inferSelect
  stages: Array<typeof scriptStageRuns.$inferSelect>
  documents: Array<typeof scriptDocuments.$inferSelect>
  // Later revisions are needed for author/conflict checks, not their bodies.
  versions: Array<Pick<typeof scriptDocumentVersions.$inferSelect, 'id' | 'documentId' | 'version' | 'actorType' | 'changeKind' | 'sourceStepRunId'> & { content: string | null }>
  proposals: Array<typeof scriptDocumentProposals.$inferSelect>
  steps: Array<Pick<typeof scriptStepRuns.$inferSelect, 'id' | 'stageRunId' | 'stage' | 'step' | 'cursorFrom' | 'cursorTo' | 'status'>>
  checkpoints: ScriptCheckpointRecord[]
  checkpointGraph?: ScriptCheckpointTopology[]
  episodes: Array<typeof scriptEpisodes.$inferSelect>
}

/** Active history stops at the current cursor's baseline. Abandoned branches
 * and earlier cursors remain readable but cannot masquerade as rollback targets. */
export function activeScriptCheckpoints<T extends ScriptCheckpointTopology>(headId: string | null, checkpoints: readonly T[]) {
  const records = new Map(checkpoints.map((item) => [item.id, item])), seen = new Set<string>(), active: T[] = []
  let id = headId
  while (id && !seen.has(id)) {
    const item = records.get(id)
    if (!item) break
    active.push(item); seen.add(id)
    if (item.kind === 'baseline') break
    id = item.parentId
  }
  return active
}

export function prepareScriptRollback(source: ScriptRollbackSources, checkpointId: string, options: { scope?: 'current' | 'history' | undefined; mode?: 'continue' | 'redo_step' | undefined } = {}) {
  const { stage } = source
  const checkpoint = source.checkpoints.find((item) => item.id === checkpointId)
  if (!checkpoint) throw new Error('SCRIPT_CHECKPOINT_NOT_FOUND')
  const conflicts: ScriptRollbackPreview['conflicts'] = []
  const conflict = (code: ScriptRollbackPreview['conflicts'][number]['code'], detail: string, target: Partial<ScriptRollbackPreview['conflicts'][number]> = {}) => conflicts.push({ code, detail, ...target })
  const graph = source.checkpointGraph ?? source.checkpoints
  const active = activeScriptCheckpoints(stage.checkpointHeadId, graph)
  const historical = options.scope === 'history'
  const definition = stage.playbookSnapshot?.stages.find(item => item.stage === stage.stage)
  const checkpointStep = checkpoint.label?.step ?? source.steps.find(item => item.id === checkpoint.stepRunId)?.step
  const redo = options.mode === 'redo_step'
  const resumeState = redo && checkpointStep ? { step: checkpointStep, cursorFrom: checkpoint.cursorFrom, cursorTo: checkpoint.cursorTo, status: 'running' as const } : checkpoint.resumeState
  if (redo && (!checkpointStep || checkpoint.kind !== 'commit')) conflict('dependency_changed', 'checkpoint_step_missing')
  if (historical && (checkpoint.inputBaseline.playbookVersionTag !== stage.playbookVersionTag
    || (definition && !definition.steps.some(item => item.no === resumeState.step)))) conflict('dependency_changed', 'workflow_changed')
  if (!(historical ? ['running', 'awaiting_checkpoint', 'blocked', 'stage_done', 'needs_rebase'] : ['running', 'awaiting_checkpoint', 'blocked']).includes(stage.status)) conflict('stage_not_active', stage.status)
  if (checkpoint.stageRunId !== stage.id || checkpoint.accountId !== stage.accountId || checkpoint.scriptId !== stage.scriptId
    || (!historical && (!active.some((item) => item.id === checkpoint.id)
    || checkpoint.cursorFrom !== (stage.cursorFrom ?? 0) || checkpoint.cursorTo !== (stage.cursorTo ?? 0)
    || checkpoint.resumeState.cursorFrom !== (stage.cursorFrom ?? 0) || checkpoint.resumeState.cursorTo !== (stage.cursorTo ?? 0)
    || checkpoint.resumeState.status !== 'running' || checkpoint.resumeState.step > stage.step))) conflict('checkpoint_not_current', checkpoint.id)
  for (const step of source.steps.filter((item) => item.status === 'running')) conflict('generation_running', step.id, { stage: step.stage })
  const descendants = historical ? graph.filter(item => item.sequence >= checkpoint.sequence || item.id === checkpoint.id) : active.slice(0, active.findIndex((item) => item.id === checkpoint.id) + 1)
  const owned = new Set(descendants.flatMap((item) => item.ownedDocumentIds))
  const targetSnapshots = redo ? checkpoint.beforeDocuments : checkpoint.afterDocuments
  const targetDocuments = new Map(targetSnapshots.map((item) => [item.id, item]))
  const order = stage.playbookSnapshot?.stages.map(item => item.stage) ?? source.stages.map(item => item.stage)
  const following = new Set(order.slice(order.indexOf(stage.stage) + 1))
  const steps = new Map(source.steps.map((item) => [item.id, item]))
  const documents: ScriptRollbackPreview['documents'] = []
  for (const id of [...owned].sort()) {
    const current = source.documents.find((item) => item.id === id && (historical || !item.deletedAt)), target = targetDocuments.get(id)
    if (!current && !target) continue // Already removed on a previous restore.
    if (!current) { conflict('document_missing', id, { documentId: id }); continue }
    if (!current.deletedAt && target && current.version === target.version && checkHash(current.content) === target.contentHash && current.title === target.title && current.finalizedVersion === target.finalizedVersion) continue
    const version = target ? source.versions.find((item) => item.documentId === id && item.version === target.version) : undefined
    if (target && (!version || version.content === null || checkHash(version.content) !== target.contentHash)) { conflict('document_missing', 'historical_version', { documentId: id }); continue }
    const later = source.versions.filter((item) => item.documentId === id && item.version > (target?.version ?? 0) && item.version <= current.version)
    for (const write of later) {
      const author = write.sourceStepRunId ? steps.get(write.sourceStepRunId) : undefined
      const ownStep = author?.stageRunId === stage.id && author.cursorFrom === (stage.cursorFrom ?? 0) && author.cursorTo === (stage.cursorTo ?? 0)
      if (ownStep || (historical && author && (author.stageRunId === stage.id || following.has(author.stage))) || write.actorType === 'human' || (!target && write.version === 1 && write.changeKind === 'created')) continue
      conflict('external_write', `v${write.version}`, { documentId: id, ...(author ? { stage: author.stage } : {}) })
    }
    documents.push({ id, title: current.title, docType: current.docType, fromVersion: current.version, toVersion: target?.version ?? null,
      manualChanges: later.some((write) => write.actorType === 'human'), restoreFinalized: Boolean(target && target.finalizedVersion === target.version),
      before: current.content, after: version?.content ?? null })
  }
  const changedIds = new Set(documents.map((item) => item.id))
  // Later stages keep their state; these are the ones whose manuscripts will show the change as stale.
  const downstreamStages = dependentStages({ definitions: stage.playbookSnapshot?.stages ?? [], following,
    documents: source.documents, changedIds })
  const discardedSteps = new Set(source.steps.filter((item) => item.stageRunId === stage.id && (historical
    ? item.cursorFrom > resumeState.cursorFrom || (item.cursorFrom === resumeState.cursorFrom && item.step >= resumeState.step && resumeState.status !== 'stage_done')
    : item.cursorFrom === (stage.cursorFrom ?? 0) && item.cursorTo === (stage.cursorTo ?? 0) && item.step >= resumeState.step)).map((item) => item.id))
  const drafts = source.proposals.filter((proposal) => ['pending', 'conflict'].includes(proposal.status)
    && ((proposal.sourceStepRunId && discardedSteps.has(proposal.sourceStepRunId)) || changedIds.has(proposal.documentId)))
    .map((proposal) => ({ id: proposal.id, documentId: proposal.documentId, title: source.documents.find((document) => document.id === proposal.documentId)?.title ?? proposal.documentId,
      manualChanges: !proposal.sourceStepRunId || proposal.updatedAt.getTime() !== proposal.createdAt.getTime() }))
  const fingerprint = checkHash({ checkpoint, options, stage: source.stages.map((item) => ({ id: item.id, stateRevision: item.stateRevision, status: item.status,
    checkpointHeadId: item.checkpointHeadId, generationRoundId: item.generationRoundId, validationConfigId: item.validationConfigId })),
    documents: source.documents.map((item) => ({ id: item.id, version: item.version, title: item.title, contentHash: checkHash(item.content), finalizedVersion: item.finalizedVersion, deletedAt: item.deletedAt })),
    episodes: source.episodes,
    proposals: source.proposals.filter((item) => ['pending', 'conflict'].includes(item.status)), steps: source.steps.map((item) => ({ id: item.id, status: item.status })),
  })
  return { checkpoint, resumeState, targetSnapshots, ownedDocumentIds: [...owned], documents, drafts, downstreamStages, conflicts,
    discardedStepIds: [...discardedSteps], fingerprint }
}
