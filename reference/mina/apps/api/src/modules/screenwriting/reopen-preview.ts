import type { PlaybookStage,ScriptReopenPreview } from '@mina/contracts/modules/screenwriting';
import type { ScriptRollbackSources } from './rollback-plan';
import { checkHash } from './validation/core';
import { dependentStages } from './stage-invalidation';

export type ScriptReopenSources = Omit<ScriptRollbackSources, 'stage' | 'checkpoints' | 'versions'>

export function prepareScriptReopenPreview(source: ScriptReopenSources, input: {
  stageRunId: string; definition: PlaybookStage; step: number; cursorFrom: number; cursorTo: number;
  restore?: { documentId: string; version: number; content: string }
}): ScriptReopenPreview {
  const stage = source.stages.find((item) => item.id === input.stageRunId)!
  const steps = source.steps.filter((item) => item.stageRunId === stage.id && ['succeeded', 'failed'].includes(item.status)
    && (item.cursorFrom > input.cursorFrom || (item.cursorFrom === input.cursorFrom && item.step >= input.step)))
  const retired = new Set([...source.steps.filter((item) => item.status === 'superseded'), ...steps].map((item) => item.id))
  const changedDocuments = new Set(input.restore ? [input.restore.documentId] : [])
  const order = stage.playbookSnapshot?.stages.map(item => item.stage) ?? source.stages.map(item => item.stage)
  const following = new Set(order.slice(order.indexOf(stage.stage) + 1))
  const documentTypes = new Set(input.definition.deliverable.map((item) => item.docType))
  const stepIds = new Set(input.definition.steps.filter(step => step.no >= input.step).map(step => step.id))
  const documents = source.documents.filter((item) => !item.deletedAt && (changedDocuments.has(item.id) || ((documentTypes.has(item.docType)
    || item.docType === 'step_result' && item.ownerStage === input.definition.stage && stepIds.has(item.ownerStepId ?? undefined))
    && (!item.episodeId || source.episodes.some((episode) => episode.id === item.episodeId && episode.number >= input.cursorFrom)))))
    .map((item) => ({ id: item.id, title: item.title, version: item.version,
      ...(item.episodeId ? { episodeNumber: source.episodes.find((episode) => episode.id === item.episodeId)?.number } : {}),
      ...(input.restore?.documentId === item.id ? { toVersion: input.restore.version, before: item.content, after: input.restore.content } : {}) }))
  // Later stages keep their state; these hold manuscripts written from what this reopen sends back to draft.
  const downstreamStages = dependentStages({ definitions: stage.playbookSnapshot?.stages ?? [], following,
    documents: source.documents, changedIds: new Set(documents.map(item => item.id)) })
  return {
    // Bind the exact read set, including manual draft edits that do not advance
    // the stage revision. This is an optimistic guard, not an authorization token.
    fingerprint: checkHash({ source, input }), expectedStateRevision: stage.stateRevision, expectedPendingStepRunId: stage.pendingStepRunId,
    stage: stage.stage, toStep: input.step, cursorFrom: input.cursorFrom, cursorTo: input.cursorTo, documents,
    steps: steps.map((item) => ({ id: item.id, step: item.step, cursorFrom: item.cursorFrom, cursorTo: item.cursorTo })),
    drafts: source.proposals.filter((item) => ['pending', 'conflict'].includes(item.status)
      && ((item.sourceStepRunId && retired.has(item.sourceStepRunId)) || changedDocuments.has(item.documentId)))
      .map((item) => ({ id: item.id, title: source.documents.find((document) => document.id === item.documentId)?.title ?? item.documentId })),
    downstreamStages,
  }
}
