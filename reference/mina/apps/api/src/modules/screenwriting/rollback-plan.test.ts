import { expect,test } from 'bun:test'
import type { ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'
import { activeScriptCheckpoints,prepareScriptRollback,type ScriptRollbackSources } from './rollback-plan'
import { checkHash } from './validation/core'

const originalBible = '## 人物 [sec_characters]\n#char 1 [ch_a001]\nname: 小林\n---\n主角\n\n## 伏笔 [sec_threads]'
const expandedBible = originalBible + '\n#char 2 [ch_b002]\nname: 新人物\n---\n配角'
function fixture(): ScriptRollbackSources {
  const at = new Date('2026-09-05T00:00:00Z')
  const stage = { id: 'stage-one', scriptId: 'script-one', accountId: 'account-a', stage: 4, step: 2, cursorFrom: 1, cursorTo: 1,
    status: 'awaiting_checkpoint', stateRevision: 5, checkpointHeadId: 'baseline', generationRoundId: null, validationConfigId: null } as ScriptRollbackSources['stage']
  const document = { id: 'bible', scriptId: stage.scriptId, accountId: stage.accountId, docType: 'story_bible', episodeId: null, title: '设定集', version: 2,
    content: expandedBible, finalizedVersion: null, deletedAt: null } as ScriptRollbackSources['documents'][number]
  const snapshot = { id: document.id, docType: document.docType, episodeId: null, title: document.title, version: 1, contentHash: checkHash(originalBible), finalizedVersion: null }
  const checkpoint: ScriptCheckpointRecord = { id: 'baseline', accountId: stage.accountId, scriptId: stage.scriptId, stageRunId: stage.id, stage: 4, sequence: 1,
    kind: 'baseline', parentId: null, stepRunId: null, restoredFromId: null, cursorFrom: 1, cursorTo: 1, ownedDocumentIds: [document.id],
    beforeDocuments: [snapshot], afterDocuments: [snapshot], resumeState: { step: 1, cursorFrom: 1, cursorTo: 1, status: 'running' },
    inputBaseline: { playbookVersionTag: 'v2', validationConfigId: null }, createdAt: at.toISOString() }
  return { stage, stages: [stage], documents: [document], proposals: [], checkpoints: [checkpoint], episodes: [],
    versions: [1, 2].map((version) => ({ id: `version-${version}`, accountId: stage.accountId, documentId: document.id, version,
      content: version === 1 ? originalBible : expandedBible, actorType: version === 1 ? 'system' : 'ai', changeKind: version === 1 ? 'created' : 'ai',
      sourceStepRunId: version === 1 ? null : 'own-step' }) as ScriptRollbackSources['versions'][number]),
    steps: [{ id: 'own-step', accountId: stage.accountId, stageRunId: stage.id, stage: 4, step: 1, cursorFrom: 1, cursorTo: 1, status: 'succeeded' } as ScriptRollbackSources['steps'][number]] }
}

test('projected checkpoint topology preserves full recovery plans and conflict detection after abandoned payloads expire', () => {
  const source = fixture(), checkpoint = source.checkpoints[0]!
  source.checkpoints.push({ ...checkpoint, id: 'abandoned-branch', sequence: 2, kind: 'commit', parentId: checkpoint.id,
    ownedDocumentIds: ['branch-document'], beforeDocuments: [], afterDocuments: [] })
  source.documents.push({ ...source.documents[0]!, id: 'branch-document', version: 1, content: 'Human branch text' })
  source.versions.push({ ...source.versions[0]!, id: 'branch-version', documentId: 'branch-document', version: 1, content: 'Human branch text', actorType: 'human' })
  for (const scope of ['current', 'history'] as const) {
    const full = prepareScriptRollback(source, checkpoint.id, { scope })
    const projected = { ...source, checkpoints: [checkpoint],
      versions: source.versions.map(version => ({ ...version, content: [...checkpoint.beforeDocuments, ...checkpoint.afterDocuments]
        .some(item => item.id === version.documentId && item.version === version.version) ? version.content : null })),
      checkpointGraph: source.checkpoints.map(({ id, parentId, sequence, kind, ownedDocumentIds }) => ({ id, parentId, sequence, kind, ownedDocumentIds })) }
    expect(prepareScriptRollback(projected, checkpoint.id, { scope })).toEqual(full)
    if (scope === 'history') expect(full.documents.some(item => item.id === 'branch-document' && item.after === null && item.manualChanges)).toBe(true)
    const external = { ...projected, steps: projected.steps.map(step => ({ ...step, stageRunId: 'outside-stage', stage: 9 })) }
    expect(prepareScriptRollback(external, checkpoint.id, { scope }).conflicts.some(item => item.code === 'external_write')).toBe(true)
  }
})

test('shared Bible writes from other cursors or stages cannot be overwritten by a local rollback', () => {
  for (const outside of [{ cursorFrom: 2, cursorTo: 2 }, { stageRunId: 'other-stage', stage: 3 }]) {
    const source = fixture()
    Object.assign(source.steps[0]!, outside)
    expect(prepareScriptRollback(source, 'baseline').conflicts.some((item) => item.code === 'external_write' && item.documentId === 'bible')).toBe(true)
  }
  const source = fixture()
  source.versions[1]!.actorType = 'human'; source.versions[1]!.sourceStepRunId = null
  const plan = prepareScriptRollback(source, 'baseline')
  expect(plan.conflicts).toEqual([])
  expect(plan.documents[0]?.manualChanges).toBe(true)
})

test('active history excludes abandoned branches and current-cursor recovery excludes completed stages and live owners', () => {
  const source = fixture(), baseline = source.checkpoints[0]!
  const abandoned = { ...baseline, id: 'abandoned', kind: 'commit' as const, parentId: baseline.id, sequence: 2 }
  const restored = { ...baseline, id: 'restored', kind: 'restore' as const, parentId: baseline.id, sequence: 3 }
  source.checkpoints.push(abandoned, restored); source.stage.checkpointHeadId = restored.id
  expect(activeScriptCheckpoints(restored.id, source.checkpoints).map((item) => item.id)).toEqual(['restored', 'baseline'])
  expect(prepareScriptRollback(source, abandoned.id).conflicts.some((item) => item.code === 'checkpoint_not_current')).toBe(true)
  source.stage.status = 'stage_done'
  expect(prepareScriptRollback(source, baseline.id).conflicts.some((item) => item.code === 'stage_not_active')).toBe(true)
  source.stage.status = 'running'; source.steps[0]!.status = 'running'
  expect(prepareScriptRollback(source, baseline.id).conflicts.some((item) => item.code === 'generation_running')).toBe(true)
  source.stage.cursorFrom = 2; source.stage.cursorTo = 2
  expect(prepareScriptRollback(source, baseline.id).conflicts.some((item) => item.code === 'checkpoint_not_current')).toBe(true)
})

test('documents already absent from the selected checkpoint need no second removal', () => {
  const source = fixture()
  source.checkpoints[0]!.afterDocuments = []
  source.documents[0]!.deletedAt = new Date()
  const result = prepareScriptRollback(source, 'baseline')
  expect(result.conflicts).toEqual([])
  expect(result.documents).toEqual([])
})

test('historical recovery restores a completed earlier stage and leaves later stages running, naming the ones that will show it as stale', () => {
  const source = fixture()
  source.stage.stage = 2; source.stage.status = 'stage_done'; source.stage.playbookVersionTag = 'v2'
  source.checkpoints[0]!.stage = 2
  source.steps[0]!.stage = 2
  source.stages.push({ ...source.stage, id: 'stage-three', stage: 3, status: 'awaiting_checkpoint' })
  source.steps.push({ ...source.steps[0]!, id: 'downstream-step', stageRunId: 'stage-three', stage: 3 })
  const independent = prepareScriptRollback(source, 'baseline', { scope: 'history' })
  expect(independent.conflicts).toEqual([])
  // Nothing in stage three was written from the bible: no stage is named, and its work is never discarded.
  expect(independent.downstreamStages).toEqual([])
  expect(independent.discardedStepIds).not.toContain('downstream-step')
  source.documents.push({ ...source.documents[0]!, id: 'plan-three', docType: 'step_result', ownerStage: 3, basisRefs: { bible: 2 } } as ScriptRollbackSources['documents'][number])
  const dependent = prepareScriptRollback(source, 'baseline', { scope: 'history' })
  expect(dependent.downstreamStages).toEqual([3])
  expect(dependent.discardedStepIds).not.toContain('downstream-step')
  expect(dependent.documents.map(item => item.id)).toEqual(['bible'])
  expect(dependent.resumeState.step).toBe(1)
})

test('historical recovery can select an older branch and cursor; redo uses the before-step snapshot', () => {
  const source = fixture(), checkpoint = source.checkpoints[0]!
  source.stage.playbookVersionTag = 'v2'; source.stage.cursorFrom = 6; source.stage.cursorTo = 10
  checkpoint.kind = 'commit'; checkpoint.stepRunId = 'own-step'
  checkpoint.label = { stageTitle: 'Outline', stepTitle: 'Conflict', step: 1, finalized: false }
  checkpoint.afterDocuments = [{ ...checkpoint.beforeDocuments[0]!, version: 2, contentHash: checkHash(expandedBible) }]
  checkpoint.resumeState.step = 2
  const continued = prepareScriptRollback(source, checkpoint.id, { scope: 'history' })
  expect(continued.conflicts).toEqual([])
  expect(continued.resumeState).toMatchObject({ step: 2, cursorFrom: 1, cursorTo: 1 })
  const redone = prepareScriptRollback(source, checkpoint.id, { scope: 'history', mode: 'redo_step' })
  expect(redone.conflicts).toEqual([])
  expect(redone.resumeState.step).toBe(1)
  expect(redone.documents[0]?.after).toBe(originalBible)
})

test('historical recovery still rejects foreign checkpoints, changed workflows and active generation', () => {
  const source = fixture()
  source.stage.playbookVersionTag = 'changed'
  expect(prepareScriptRollback(source, 'baseline', { scope: 'history' }).conflicts.some(item => item.code === 'dependency_changed')).toBe(true)
  source.checkpoints[0]!.accountId = 'other'
  source.steps[0]!.status = 'running'
  const codes = prepareScriptRollback(source, 'baseline', { scope: 'history' }).conflicts.map(item => item.code)
  expect(codes).toContain('checkpoint_not_current')
  expect(codes).toContain('generation_running')
})

test('stages advance side by side: a stage restores its own history while an earlier stage is still being written', () => {
  const source = fixture()
  source.stage.status = 'needs_rebase'; source.stage.playbookVersionTag = 'v2'
  source.stages.unshift({ ...source.stage, id: 'upstream-stage', stage: 2, status: 'running' })
  expect(prepareScriptRollback(source, 'baseline', { scope: 'history' }).conflicts).toEqual([])
})
