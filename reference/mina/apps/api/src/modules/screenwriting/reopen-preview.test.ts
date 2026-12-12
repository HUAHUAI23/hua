import { expect,test } from 'bun:test'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { prepareScriptReopenPreview,type ScriptReopenSources } from './reopen-preview'

test('reopen preview distinguishes retained text, retired drafts and the later stages that will see the change as stale', () => {
  const source = {
    stages: [{ id: 'stage-four', stage: 4, stateRevision: 5, status: 'stage_done', pendingStepRunId: null }, { id: 'stage-three', stage: 3, status: 'stage_done' }],
    documents: [{ id: 'early', title: 'Early', docType: 'episode_screenplay', episodeId: 'ep-one', version: 2 },
      { id: 'later', title: 'Later', docType: 'episode_screenplay', episodeId: 'ep-two', version: 3, content: 'manual text' }],
    episodes: [{ id: 'ep-one', number: 1 }, { id: 'ep-two', number: 2 }],
    steps: [{ id: 'keep', stageRunId: 'stage-four', step: 6, cursorFrom: 1, cursorTo: 1, status: 'succeeded' },
      { id: 'rerun', stageRunId: 'stage-four', step: 1, cursorFrom: 2, cursorTo: 2, status: 'succeeded' }],
    artifacts: [{ id: 'execution', stageRunId: 'stage-four', stepRunId: 'rerun', key: 'episode_execution_plan', episode: 2, status: 'confirmed', inputRefs: [] },
      { id: 'visual', stageRunId: 'stage-three', stepRunId: 'other', key: 'visual_plan', episode: 2, status: 'confirmed', inputRefs: [{ kind: 'artifact', id: 'execution' }] }],
    proposals: [{ id: 'draft', sourceStepRunId: 'rerun', documentId: 'later', status: 'pending', proposedContent: 'draft bytes' }],
  } as unknown as ScriptReopenSources
  const input = { stageRunId: 'stage-four', definition: resolveScriptPlaybook('zh-Hans').stages[3]!, step: 1, cursorFrom: 2, cursorTo: 2 }
  const preview = prepareScriptReopenPreview(source, input)
  expect(preview.steps.map((item) => item.id)).toEqual(['rerun'])
  expect(preview.documents.map((item) => item.id)).toEqual(['later'])
  expect(preview.documents[0]?.toVersion).toBeUndefined()
  expect(preview.drafts.map((item) => item.id)).toEqual(['draft'])
  // Later stages keep their state; none of their manuscripts rests on what this reopen sends back to draft.
  expect(preview.downstreamStages).toEqual([])
  const dependent = { ...source, documents: [...source.documents, { id: 'plan', title: 'Plan', docType: 'step_result', ownerStage: 3, version: 1, basisRefs: { later: 3 } }] } as unknown as ScriptReopenSources
  expect(prepareScriptReopenPreview(dependent, input).downstreamStages).toEqual([3])
  source.proposals[0]!.proposedContent = 'edited draft'
  expect(prepareScriptReopenPreview(source, input).fingerprint).not.toBe(preview.fingerprint)
  expect(source.steps[1]?.status).toBe('succeeded')
})
