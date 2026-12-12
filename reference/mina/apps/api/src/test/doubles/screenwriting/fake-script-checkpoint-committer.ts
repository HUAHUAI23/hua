import { ScriptCheckpointRecordSchema, scriptCheckpointSummary, scriptCheckpointSearchText, type ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'
import type { ScriptCheckpointCommitter } from '../../../modules/screenwriting/checkpoint-committer'
import { ScriptDocumentsService } from '../../../modules/screenwriting/services/script-documents.service'
import { checkHash } from '../../../modules/screenwriting/validation/core'
import type { FakeScreenwritingRepository } from './fake-screenwriting.repository'
import type { FakeScreenwritingRuntimeRepository } from './fake-screenwriting-runtime.repository'

/** In-memory confirmation history for service tests. Transactional restoration
 * is covered with the production PostgreSQL committer, never simulated here. */
export function fakeScriptCheckpointCommitter(repository: FakeScreenwritingRepository, runtime: FakeScreenwritingRuntimeRepository): ScriptCheckpointCommitter {
  const histories = new Map<string, { headId: string | null; items: ScriptCheckpointRecord[] }>()
  const documents = new ScriptDocumentsService(repository)
  const history = (accountId: string, scriptId: string, stage: number) => {
    const key = JSON.stringify([accountId, scriptId, stage])
    if (!histories.has(key)) histories.set(key, { headId: null, items: [] })
    return histories.get(key)!
  }
  const capture = async (accountId: string, scriptId: string) => (await repository.listDocuments({ accountId, scriptId })).map(document => ({
    ...document, episodeId: document.episodeId ?? null, finalizedVersion: document.finalizedVersion ?? null, contentHash: checkHash(document.content),
  }))
  return {
    async page(accountId, scriptId, query, stage) {
      const records = [...histories.values()].flatMap(value => value.items).filter(item => item.accountId === accountId && item.scriptId === scriptId
        && (stage === undefined || item.stage === stage)).map(scriptCheckpointSummary)
        .filter(item => (!query.stepRunId || item.stepRunId === query.stepRunId) && (!query.documentId || item.results.some(result => result.id === query.documentId))
          && (!query.search || scriptCheckpointSearchText(item).includes(query.search.toLocaleLowerCase())))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      let after: [string, string] | undefined
      if (query.cursor) {
        try {
          const value = JSON.parse(Buffer.from(query.cursor, 'base64url').toString())
          if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string' || !Number.isFinite(Date.parse(value[0]))) throw new Error('Invalid cursor')
          after = value as [string, string]
        } catch { throw new Error('SCRIPT_CHECKPOINT_CURSOR_INVALID') }
      }
      const rows = records.filter(item => !after || item.createdAt < after[0] || item.createdAt === after[0] && item.id < after[1])
      const items = rows.slice(0, query.limit), last = items.at(-1)
      return { headId: stage === undefined ? null : history(accountId, scriptId, stage).headId, items,
        ...(rows.length > query.limit && last ? { nextCursor: Buffer.from(JSON.stringify([last.createdAt, last.id])).toString('base64url') } : {}) }
    },
    async detail(accountId, scriptId, id) {
      return [...histories.values()].flatMap(value => value.items).find(item => item.accountId === accountId && item.scriptId === scriptId && item.id === id)
    },
    async chain(accountId, scriptId, stage) {
      const stored = history(accountId, scriptId, stage)
      return { headId: stored.headId, items: stored.items.map(({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState, label }) =>
        ({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState, ...(label ? { label } : {}) })) }
    },
    async ensureBaseline(input) {
      const run = (await runtime.findStageRun(input.accountId, input.scriptId, input.stage))!
      if (!run || (run.stateRevision ?? 1) !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      const stored = history(input.accountId, input.scriptId, input.stage)
      if (stored.headId) return stored.items[0]!
      const snapshots = await capture(input.accountId, input.scriptId)
      const record = ScriptCheckpointRecordSchema.parse({ ...input, id: crypto.randomUUID(), stageRunId: run.id,
        sequence: 1, kind: 'baseline', parentId: null, stepRunId: null, restoredFromId: null,
        cursorFrom: run.cursorFrom ?? 0, cursorTo: run.cursorTo ?? 0, beforeDocuments: snapshots, afterDocuments: snapshots,
        resumeState: { step: run.step, cursorFrom: run.cursorFrom ?? 0, cursorTo: run.cursorTo ?? 0, status: 'running' },
        inputBaseline: { playbookVersionTag: null, validationConfigId: null }, createdAt: input.timestamp })
      stored.items.unshift(record); stored.headId = record.id
      return record
    },
    async commit(input) {
      const { accountId, stageUpdate: { scriptId, stage } } = input
      const run = (await runtime.findStageRun(accountId, scriptId, stage))!
      const stored = history(accountId, scriptId, stage), beforeDocuments = await capture(accountId, scriptId)
      const applied = await documents.applyPreparedStepProposals(accountId, input.prepared ?? await documents.prepareStepProposals(accountId, input.proposalIds))
      await runtime.updateStepOutputs({ accountId, stepRunId: input.stepRunId, status: 'applied', timestamp: input.timestamp,
        appliedVersions: Object.fromEntries(applied.map(document => [document.id, document.version])) })
      for (const id of input.finalizeDocumentIds) await documents.finalize(accountId, id)
      const stageRun = (await runtime.updateStageRun(input.stageUpdate))!
      const definition = run.playbookSnapshot!.stages.find(item => item.stage === stage)!, step = definition.steps.find(item => item.no === run.step)!
      const record = ScriptCheckpointRecordSchema.parse({ id: crypto.randomUUID(), accountId, scriptId, stage, stageRunId: run.id,
        sequence: stored.items.length + 1, kind: 'commit', parentId: stored.headId, stepRunId: input.stepRunId, restoredFromId: null,
        cursorFrom: run.cursorFrom ?? 0, cursorTo: run.cursorTo ?? 0, ownedDocumentIds: input.ownedDocumentIds,
        outputDocumentIds: applied.map(document => document.id), beforeDocuments, afterDocuments: await capture(accountId, scriptId),
        label: { stageTitle: definition.title ?? '', stepTitle: step.title, step: run.step, stepId: step.id, finalized: step === definition.steps.at(-1) },
        resumeState: { step: stageRun.step, cursorFrom: stageRun.cursorFrom ?? 0, cursorTo: stageRun.cursorTo ?? 0, status: stageRun.status },
        inputBaseline: { playbookVersionTag: null, validationConfigId: null }, createdAt: input.timestamp })
      stored.items.unshift(record); stored.headId = record.id
      return { documents: applied, stageRun }
    },
    async previewRollback() { throw new Error('Use the PostgreSQL fixture to verify restoration') },
    async rollback() { throw new Error('Use the PostgreSQL fixture to verify restoration') },
  }
}
