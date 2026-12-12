import { expect, test } from 'bun:test'
import type { ScriptCheckpointRecord, ScriptDocument, ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { followedScriptStage, scriptTimelineSources, validateScriptContextSources } from '@mina/contracts/modules/screenwriting'
import type { ScriptContextSource, ScriptEpisode } from '@mina/contracts/modules/screenwriting'
import { defaultMethodStages, shortDramaSkeleton as blankFreeCreationStages } from './method-pack/free-creation'
import { referencedEpisodes, resolveExplicitScriptContext } from './explicit-context'
import { checkHash } from './validation/core'

function fixture() {
  const stage = blankFreeCreationStages('zh-Hans')[0]!
  stage.steps = [1, 2, 3, 4].map(no => ({ ...stage.steps[0]!, no, title: `Step ${no}` }))
  const context = { includeInitialInput: false, sources: [1, 2].map(step => ({ kind: 'step_final' as const, stage: 1, step })) }
  stage.steps[3]!.context = context
  const request = context
  const contents = ['', 'First confirmed', 'Second confirmed', 'EXCLUDED THIRD STEP']
  const items: ScriptCheckpointRecord[] = [1, 2, 3].map(step => ({ id: `checkpoint-${step}`, accountId: 'account', scriptId: 'script', stageRunId: 'stage', stage: 1,
    sequence: step, kind: 'commit', parentId: step > 1 ? `checkpoint-${step - 1}` : null, stepRunId: `run-${step}`, restoredFromId: null,
    cursorFrom: 0, cursorTo: 0, ownedDocumentIds: ['document'], beforeDocuments: [], afterDocuments: [{ id: 'document', docType: 'synopsis_package', episodeId: null,
      title: 'Synopsis', version: step + 1, contentHash: checkHash(contents[step]), finalizedVersion: null }],
    resumeState: { step: step + 1, cursorFrom: 0, cursorTo: 0, status: 'running' }, label: { stageTitle: 'Synopsis', stepTitle: `Step ${step}`, step, finalized: false },
    inputBaseline: { playbookVersionTag: 'method', validationConfigId: null }, createdAt: '2026-09-22T00:00:00.000Z' }))
  const input = { stages: [stage], request, initialInput: 'EXCLUDED INITIAL MATERIAL', run: { stage: 1, step: 4 } as ScriptStageRun,
    documents: [{ id: 'document', docType: 'synopsis_package', version: 4, content: contents[3] } as ScriptDocument], episodes: [],
    targets: [{ documentId: 'document', docType: 'synopsis_package', sectionId: 'sec_body', content: contents[3]! }] }
  const loaded: string[] = []
  // Selection receives topology only, as the ledger serves it; snapshots load by id.
  const repository = { async history() { return { headId: 'checkpoint-3', items: items.map(({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState, label }) =>
      ({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState: { ...resumeState }, ...(label ? { label } : {}) })) } },
    async checkpoint(id: string) { loaded.push(id); return items.find(item => item.id === id) },
    async version(documentId: string, version: number) { return { id: `version-${version}`, documentId, version, content: contents[version - 1]!, actorType: 'ai' as const, changeKind: 'ai' as const, authoredAt: '2026-09-22T00:00:00.000Z' } },
    async stepNumber(id: string) { return Number(id.split('-').at(-1)) } }
  return { input, repository, items, loaded, context }
}

test('step four receives only the selected first and second confirmations', async () => {
  const { input, repository } = fixture()
  const resolved = await resolveExplicitScriptContext(input, repository)
  expect(resolved.readSections.map(item => item.content)).toEqual(['First confirmed', 'Second confirmed'])
  expect(resolved.upstream).toBe('')
  expect(JSON.stringify({ readSections: resolved.readSections, upstream: resolved.upstream, related: resolved.relatedDocuments })).not.toContain('EXCLUDED')
  expect(resolved.inputRefs.map(ref => ref.revision)).toEqual([2, 3, 4])
  expect(resolved.contextSources).toContainEqual({ stage: 1, step: 2, checkpointId: 'checkpoint-2', documentId: 'document', version: 3, title: 'Synopsis', purpose: 'reference' })
})

test('selection reads topology and loads only the chosen snapshots', async () => {
  const { input, repository, loaded } = fixture()
  await resolveExplicitScriptContext(input, repository)
  // Steps one and two are selected; the newer third checkpoint is walked but never loaded.
  expect([...new Set(loaded)].sort()).toEqual(['checkpoint-1', 'checkpoint-2'])
  const unavailable = { ...repository, async checkpoint() { return undefined } }
  await expect(resolveExplicitScriptContext(input, unavailable)).rejects.toMatchObject({ code: 'SCRIPT_CONTEXT_SOURCE_UNAVAILABLE' })
})

test('a step writes over its own current text and initial material is opt in', async () => {
  const { input, repository } = fixture()
  const current = await resolveExplicitScriptContext({ ...input, request: { ...input.request, includeInitialInput: true } }, repository)
  expect(current.targets[0]?.content).toBe('EXCLUDED THIRD STEP')
  expect(current.upstream).toBe('EXCLUDED INITIAL MATERIAL')
})

test('abandoned branches, missing versions and forward references cannot silently fall back to current text', async () => {
  const { input, repository, items } = fixture()
  items[2]!.parentId = items[0]!.id
  // Step two is not on the current line of work: nothing is read for it, the run says so, and no live draft stands in.
  const abandoned = await resolveExplicitScriptContext(input, repository)
  expect(abandoned.readSections.map(item => item.content)).toEqual(['First confirmed'])
  expect(abandoned.misses).toEqual([{ stage: 1, step: 2, title: 'Step 2' }])
  items[2]!.parentId = items[1]!.id
  const current = input.stages[0]!.steps[3]!
  const { context } = fixture()
  current.context = { ...context, sources: [{ kind: 'step_final', stage: 1, step: 4 }] }
  await expect(resolveExplicitScriptContext(input, repository)).rejects.toMatchObject({ code: 'SCRIPT_CONTEXT_SOURCE_UNAVAILABLE' })
  current.context = context
  items[1]!.afterDocuments[0]!.contentHash = 'a'.repeat(64)
  await expect(resolveExplicitScriptContext(input, repository)).rejects.toMatchObject({ code: 'SCRIPT_CONTEXT_SOURCE_UNAVAILABLE' })
})

test('whole-stage sources use adopted immutable versions and legacy checkpoints can resolve their step run', async () => {
  const { input, repository, items } = fixture()
  delete items[0]!.label; delete items[1]!.label
  expect((await resolveExplicitScriptContext(input, repository)).readSections).toHaveLength(2)
  items[2]!.resumeState.status = 'stage_done'
  items[2]!.afterDocuments[0]!.finalizedVersion = 3
  const stage2 = { ...input.stages[0]!, stage: 2, steps: [{ ...input.stages[0]!.steps[0]!, no: 1 }] }
  const context = { includeInitialInput: false, sources: [{ kind: 'stage_final' as const, stage: 1 }] }
  stage2.steps[0]!.context = context
  const resolved = await resolveExplicitScriptContext({ ...input, stages: [...input.stages, stage2], run: { ...input.run, stage: 2, step: 1 }, request: context }, repository)
  expect(resolved.readSections[0]?.content).toBe('Second confirmed')
})

test('an episode reads the adopted results of its own stage across the continuity window, in full, with immutable versions and reuse hashes', async () => {
  const stage = { ...blankFreeCreationStages('zh-Hans')[3]!, stage: 24 }
  expect(stage.episodic?.continuity).toBe(3)
  const documents = [1, 2, 3, 4].map(episode => ({ id: `script-${episode}`, episodeId: `ep-${episode}`, docType: 'episode_screenplay',
    title: `Episode ${episode}`, version: 9, finalizedVersion: episode === 2 ? 4 : 2, content: 'UNADOPTED EDIT' } as ScriptDocument))
  const input = { stages: [stage], run: { stage: 24, step: 1, cursorFrom: 3, cursorTo: 3 } as ScriptStageRun,
    request: { includeInitialInput: false, sources: [] },
    initialInput: '', documents, episodes: [1, 2, 3, 4].map(number => ({ id: `ep-${number}`, number })) as any,
    targets: [{ documentId: 'plan-3', docType: 'step_result', sectionId: 'sec_body', episodeId: 'ep-3', episodeNumber: 3, content: '' }] }
  const requested: string[] = []
  const fullText = (id: string, version: number) => `${id}@${version}\n${'已采用正文：钢笔交给林见鹿。'.repeat(1000)}\n最后一句完整保留。`
  const repository = { async history() { throw new Error('No step history selected') }, async stepNumber() { return undefined },
    async checkpoint(): Promise<undefined> { throw new Error('No step history selected') },
    async version(id: string, version: number) { requested.push(`${id}@${version}`); return { id: `${id}@${version}`, documentId: id, version,
      content: fullText(id, version), actorType: 'ai' as const, changeKind: 'ai' as const, authoredAt: '2026-09-27T00:00:00Z' } } }
  const context = await resolveExplicitScriptContext(input, repository)
  expect(requested).toEqual(['script-1@2', 'script-2@4'])
  expect(context.readSections.map(section => section.content)).toEqual([fullText('script-1', 2), fullText('script-2', 4)])
  expect(context.readSections.map(section => section.episodeNumber)).toEqual([1, 2])
  expect(context.contextSources[1]).toMatchObject({ stage: 24, documentId: 'script-2', version: 4, purpose: 'reference' })
  expect(context.inputRefs[1]?.contentHash).toBe(checkHash(fullText('script-2', 4)))
  documents[1]!.finalizedVersion = 5
  const revised = await resolveExplicitScriptContext(input, repository)
  expect(revised.inputRefs[1]?.revision).toBe(5)
  expect(revised.inputRefs[1]?.contentHash).not.toBe(context.inputRefs[1]?.contentHash)
  documents[1]!.finalizedVersion = undefined
  expect((await resolveExplicitScriptContext(input, repository)).readSections.map(section => section.episodeNumber)).toEqual([1])
  input.run.cursorFrom = 1; input.run.cursorTo = 1; input.targets[0]!.episodeNumber = 1
  expect((await resolveExplicitScriptContext(input, repository)).readSections).toEqual([])
})

test('continuity follows the stage, not the result name; zero continuity reads no other episode', async () => {
  const stage = { ...blankFreeCreationStages('zh-Hans')[0]!, stage: 7, deliverable: [{ id: 'sec_body', title: 'Ad copy', placeholder: '', docType: 'ad_copy' }],
    episodic: { batchSize: 1, resumeStep: 1, continuity: 1 } }
  const documents = [1, 2].map(episode => ({ id: `copy-${episode}`, episodeId: `ep-${episode}`, docType: 'ad_copy', title: `Copy ${episode}`,
    version: 3, finalizedVersion: 3, content: 'adopted' } as ScriptDocument))
  const input = { stages: [stage], run: { stage: 7, step: 1, cursorFrom: 2, cursorTo: 2 } as ScriptStageRun,
    request: { includeInitialInput: false, sources: [] }, initialInput: '', documents,
    episodes: [1, 2].map(number => ({ id: `ep-${number}`, number })) as any,
    targets: [{ documentId: 'copy-2', docType: 'ad_copy', sectionId: 'sec_body', episodeId: 'ep-2', episodeNumber: 2, content: '' }] }
  const repository = { async history() { return { headId: null, items: [] } }, async stepNumber() { return undefined }, async checkpoint() { return undefined },
    async version(id: string, version: number) { return { id: `${id}@${version}`, documentId: id, version, content: `${id}@${version}`, actorType: 'ai' as const, changeKind: 'ai' as const, authoredAt: '2026-11-04T00:00:00Z' } } }
  expect((await resolveExplicitScriptContext(input, repository)).readSections.map(section => section.documentId)).toEqual(['copy-1'])
  expect((await resolveExplicitScriptContext({ ...input, stages: [{ ...stage, episodic: { ...stage.episodic, continuity: 0 } }] }, repository)).readSections).toEqual([])
})

function episodeFixture() {
  const stages = defaultMethodStages('zh-Hans')
  const outline = stages.find(stage => stage.stage === 3)!, script = stages.find(stage => stage.stage === 4)!
  const episodes = [1, 2, 3, 4, 5, 6, 7].map(number => ({ id: `ep-${number}`, number })) as ScriptEpisode[]
  const adopted = (docType: string, episode: number, title: string) => ({ id: `${docType}-${episode}`, episodeId: `ep-${episode}`, docType, title,
    version: 3, finalizedVersion: 2, content: 'LIVE DRAFT' } as ScriptDocument)
  // Outlines are adopted for episodes 1-5; scripts for episodes 1-2 only.
  const documents = [...[1, 2, 3, 4, 5].map(episode => adopted('episode_beatsheet', episode, `细纲 ${episode}`)),
    ...[1, 2].map(episode => adopted('episode_screenplay', episode, `正文 ${episode}`))]
  const loaded: string[] = []
  const repository = { async history() { return { headId: null, items: [] } }, async stepNumber() { return undefined }, async checkpoint() { return undefined },
    async version(id: string, version: number) { loaded.push(id); return { id: `${id}@${version}`, documentId: id, version, content: `${id}@${version}`, actorType: 'ai' as const, changeKind: 'ai' as const, authoredAt: '2026-11-12T00:00:00Z' } } }
  const target = (docType: string, episode: number) => ({ documentId: `${docType}-${episode}`, docType, sectionId: 'sec_body', episodeId: `ep-${episode}`, episodeNumber: episode, content: '' })
  return { stages, outline, script, episodes, documents, repository, loaded, target }
}

test('a following stage reads the episode it writes and the next one from the stage it follows', async () => {
  const { stages, script, episodes, documents, repository, target } = episodeFixture()
  expect(script.episodic?.follows).toBe(3)
  // The default method keeps every step on its automatic timeline; the link sets what it reads of the outlines.
  expect(script.steps[0]!.context!.sources).toBeUndefined()
  const sources = scriptTimelineSources(stages, script, script.steps[0]!)
  expect(sources).toContainEqual({ kind: 'stage_final', stage: 3, episodes: { before: 0, after: 1 } })
  const resolved = await resolveExplicitScriptContext({ stages, request: { includeInitialInput: false, sources }, initialInput: '',
    run: { stage: 4, step: 1, cursorFrom: 3, cursorTo: 3 } as ScriptStageRun, documents, episodes, targets: [target('episode_screenplay', 3)] }, repository)
  // Outlines 3 and 4 plus scripts 1-2 within continuity; never a live draft, never outline 5.
  expect(resolved.readSections.map(section => section.documentId)).toEqual(['episode_beatsheet-3', 'episode_beatsheet-4', 'episode_screenplay-1', 'episode_screenplay-2'])
  expect(JSON.stringify(resolved.readSections)).not.toContain('LIVE DRAFT')
  // The synopsis and outline stages were never written: reported, not silently skipped.
  expect(resolved.misses.map(miss => miss.stage)).toEqual([1, 2])
})

test('an episode the followed stage has not adopted is written without it and reported as missing', async () => {
  const { stages, script, episodes, documents, repository, target } = episodeFixture()
  const resolved = await resolveExplicitScriptContext({ stages, request: { includeInitialInput: false, sources: scriptTimelineSources(stages, script, script.steps[0]!) }, initialInput: '',
    run: { stage: 4, step: 1, cursorFrom: 6, cursorTo: 6 } as ScriptStageRun, documents, episodes, targets: [target('episode_screenplay', 6)] }, repository)
  expect(resolved.readSections.map(section => section.documentId)).toEqual([])
  expect(resolved.misses).toContainEqual({ stage: 3, title: '分集细纲', episodeNumber: 6 })
})

test('a reverse reference reads the nearest adopted later-stage results before each episode of the batch', async () => {
  const { stages, outline, episodes, documents, repository, loaded, target } = episodeFixture()
  const sources = scriptTimelineSources(stages, outline, outline.steps[0]!)
  expect(sources).toContainEqual({ kind: 'stage_final', stage: 4, episodes: { before: 2, after: 0 } })
  const resolved = await resolveExplicitScriptContext({ stages, request: { includeInitialInput: false, sources }, initialInput: '',
    run: { stage: 3, step: 1, cursorFrom: 6, cursorTo: 7 } as ScriptStageRun, documents, episodes,
    targets: [target('step_result', 6), target('step_result', 7)] }, repository)
  // Scripts stop at episode 2: both episodes read scripts 1-2; continuity adds outlines 4-5 to both.
  const sections = new Map(resolved.readSections.map(section => [section.documentId, section.forEpisodes]))
  expect(sections.get('episode_screenplay-1')).toEqual([6, 7])
  expect(sections.get('episode_screenplay-2')).toEqual([6, 7])
  expect(sections.get('episode_beatsheet-4')).toEqual([6, 7])
  expect(sections.get('episode_beatsheet-5')).toEqual([6, 7])
  expect(loaded.filter(id => id.startsWith('episode_screenplay'))).toEqual(['episode_screenplay-1', 'episode_screenplay-2'])
  // Not having later scripts yet is normal for a reverse reference.
  expect(resolved.misses.some(miss => miss.stage === 4)).toBe(false)
})

test('the episode range is part of the reference: nearest earlier, next and all episodes', () => {
  expect(referencedEpisodes([1, 2, 3, 5, 8], 6, undefined, false)).toEqual([])
  expect(referencedEpisodes([1, 2, 3, 5, 6, 7, 8], 6, { before: 1, after: 1 }, false)).toEqual([5, 6, 7])
  expect(referencedEpisodes([1, 2, 3], 6, { before: 2, after: 0 }, true)).toEqual([2, 3])
  expect(referencedEpisodes([1, 2, 6, 7], 6, { before: 0, after: 3 }, true)).toEqual([])
  expect(referencedEpisodes([1, 2, 6, 7], 6, 'all', true)).toEqual([1, 2])
  expect(referencedEpisodes([1, 2, 6, 7], 6, 'all', false)).toEqual([1, 2, 6, 7])
})

test('a reverse reference is valid only between episode stages and only for earlier episodes', () => {
  const stages = defaultMethodStages('zh-Hans')
  expect(validateScriptContextSources(stages)).toEqual([])
  const withSources = (stage: number, sources: ScriptContextSource[]) => stages.map(item => item.stage === stage ? { ...item, steps: item.steps.map((step, index) => index === 0
    ? { ...step, context: { includeInitialInput: true, sources } } : step) } : item)
  expect(validateScriptContextSources(withSources(3, [{ kind: 'stage_final', stage: 4, episodes: { before: 2, after: 0 } }]))).toEqual([])
  expect(validateScriptContextSources(withSources(3, [{ kind: 'stage_final', stage: 4 }]))).toEqual(['context_source_must_precede_step:3:1:4'])
  expect(validateScriptContextSources(withSources(1, [{ kind: 'stage_final', stage: 4, episodes: { before: 2, after: 0 } }]))).toEqual(['context_source_must_precede_step:1:1:4'])
})

test('the link sets the default reads only while it is valid, and a stage without it reads its own episode', () => {
  const stages = defaultMethodStages('zh-Hans')
  const outline = stages.find(stage => stage.stage === 3)!, script = stages.find(stage => stage.stage === 4)!
  const unlinked = stages.map(stage => stage === script ? { ...script, episodic: { ...script.episodic!, follows: undefined } } : stage)
  expect(scriptTimelineSources(unlinked, unlinked[3]!, script.steps[0]!)).toContainEqual({ kind: 'stage_final', stage: 3 })
  expect(scriptTimelineSources(unlinked, outline, outline.steps[0]!).some(source => source.stage === 4)).toBe(false)
  // Reordered so the followed stage comes later: the link no longer holds.
  const reordered = [stages[0]!, stages[1]!, script, outline]
  expect(followedScriptStage(reordered, script)).toBeUndefined()
  expect(scriptTimelineSources(reordered, outline, outline.steps[0]!).filter(source => source.stage === 4)).toEqual([{ kind: 'stage_final', stage: 4 }])
})
