import { expect, test } from 'bun:test'
import { normalizeScriptStage, scriptTimelineSources, validateWorkflow, validateScriptContextSources } from '@mina/contracts/modules/screenwriting'
import { defaultMethodStages as freeCreationStages } from './method-pack/free-creation'
import { ScriptStepRunner } from './engine/step-runner'
import { ScriptDocumentsService } from './services/script-documents.service'
import { FakeScreenwritingRepository } from '../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { ScriptStagesService } from './services/script-stages.service'
import { ScriptsService } from './services/scripts.service'
import { shortDramaSkeleton as blankFreeCreationStages } from './method-pack/free-creation'
import type { ScriptStreamingModelInput } from './capability/model-gateway'
import { readScriptUserMessage } from './capability/context-assembler'

test('normalization assigns stable owners, one output per intermediate step, and one final manuscript', () => {
  const stages = freeCreationStages('en').map(normalizeScriptStage)
  expect(validateWorkflow(stages)).toEqual([])
  for (const stage of stages) {
    expect(normalizeScriptStage(stage)).toEqual(stage)
    expect(stage.deliverable).toHaveLength(1)
    for (const step of stage.steps.slice(0, -1)) {
      expect(step.writes).toHaveLength(1)
      expect(step.writes[0]).toMatchObject({ docType: 'step_result', ownerStepId: step.id })
    }
    expect(stage.steps.at(-1)!.writes.map(write => write.docType)).toEqual(stage.deliverable.map(result => result.docType))
    expect(stage.steps.at(-1)!.checkpoint).toBe('required')
  }
  const stage = stages[1]!, third = stage.steps[2]!
  expect(scriptTimelineSources(stages, stage, third)).toEqual([
    { kind: 'stage_final', stage: 1 },
    ...stage.steps.slice(0, 2).map(step => ({ kind: 'step_final' as const, stage: 2, step: step.no, stepId: step.id })),
  ])
})

test('the graph rejects forward references, missing owners and final results shared between stages', () => {
  const stages = freeCreationStages('en').map(normalizeScriptStage)
  stages[0]!.steps[0]!.context = { includeInitialInput: true, sources: [{ kind: 'step_final', stage: 1, step: 2, stepId: stages[0]!.steps[1]!.id! }] }
  expect(validateScriptContextSources(stages)).toContain('context_source_must_precede_step:1:1:1')
  stages[0]!.steps[0]!.context = { includeInitialInput: true, sources: [] }
  stages[0]!.steps[0]!.writes[0]!.ownerStepId = 'another-step'
  expect(validateWorkflow(stages)).toContain('workflow_step_owner_invalid:1:1')
  stages[1]!.deliverable = stages[0]!.deliverable
  expect(validateWorkflow(stages)).toContain('workflow_shared_stage_result:2:synopsis_package')
  expect(validateWorkflow(stages)).toContain('workflow_stage_result_mismatch:2')
})

test('the generation boundary rejects a sibling step target before calling any model', async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository(), timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'author', id: 'isolation-script', title: 'Boundary', locale: 'en', timestamp })
  const stageRun = await runtime.createStageRun({ accountId: 'author', id: 'isolation-run', scriptId: script.id, sessionId: 'isolation-session', stage: 1, status: 'running', timestamp })
  let calls = 0
  const runner = new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), {
    async generateCreativeText() { calls++; throw new Error('Unexpected model call') },
    async extractStructuredData() { calls++; throw new Error('Unexpected model call') },
  })
  const playbook = resolveScriptPlaybook('en')
  await expect(runner.run({ accountId: 'author', script, stageRun, playbook, upstream: 'Material', targets: [{
    content: 'Sibling content must stay private', docType: 'step_result', sectionId: 'sec_body', documentId: 'sibling-document',
    ownerStage: 1, ownerStepId: playbook.stages[0]!.steps[1]!.id!,
  }] })).rejects.toThrow('SCRIPT_STEP_OUTPUT_MISMATCH:ownership')
  expect(calls).toBe(0)
})

test('episode three generation carries the two adopted scripts and its own outline through the real service and runner', async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
  const accountId = 'continuity-author', timestamp = new Date().toISOString()
  const script = await scripts.create(accountId, undefined, { title: 'Continuity', locale: 'en', initialInput: 'The complete story premise.' })
  await repository.updateScript({ accountId, scriptId: script.id, totalEpisodes: 4, timestamp })
  await scripts.materializeEpisodes(accountId, script.id)
  const episodes = await repository.listEpisodes(accountId, script.id)
  const fullText = (episode: number) => `Adopted episode ${episode}: ${'The pen was given to Lin. '.repeat(1000)}The ending stays intact.`
  for (const episode of episodes) for (const docType of ['episode_beatsheet', 'episode_screenplay']) {
    const document = await repository.createDocument({ accountId, scriptId: script.id, episodeId: episode.id,
      id: `${docType}-${episode.number}`, docType, title: `${docType} ${episode.number}`, timestamp, versionId: `${docType}-${episode.number}-v1`,
      content: docType === 'episode_screenplay' ? fullText(episode.number) : `Outline for episode ${episode.number}` })
    await documents.finalize(accountId, document.id)
    // A later working edit must not replace the immutable adopted reference.
    if (episode.number < 3) await repository.replaceDocument({ accountId, documentId: document.id, expectedVersion: 1,
      content: 'UNADOPTED WORKING EDIT', actorType: 'human', changeKind: 'manual', timestamp, versionId: `${document.id}-v2` })
  }
  const calls: ScriptStreamingModelInput[] = []
  const runner = new ScriptStepRunner(runtime, documents, {
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText(input) {
      await input.beforeCall?.()
      if (!input.trace.callId?.startsWith('reply_')) calls.push(input)
      return { value: 'Episode 3: the story continues.', usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
    },
  })
  const playbook = resolveScriptPlaybook('en', { stages: blankFreeCreationStages('en') })
  const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner, { async resolve() { return playbook } })
  await stages.start(accountId, script.id, 4)
  await runtime.updateStageRun({ accountId, scriptId: script.id, stage: 4, cursorFrom: 3, cursorTo: 3, timestamp })
  const versionReads: string[] = []
  const readVersion = repository.findDocumentVersion.bind(repository)
  repository.findDocumentVersion = async (account, id, version) => { versionReads.push(id); return readVersion(account, id, version) }
  await stages.runStep({ accountId, scriptId: script.id, stage: 4 })
  expect(calls).toHaveLength(1)
  const packet = readScriptUserMessage(calls[0]!.user) as any
  expect(packet.cursor).toMatchObject({ from: 3, to: 3 })
  expect(packet.readSections.map((section: any) => section.documentId)).toEqual(['episode_screenplay-1', 'episode_screenplay-2', 'episode_beatsheet-3'])
  expect(packet.readSections.slice(0, 2).map((section: any) => section.content)).toEqual([fullText(1), fullText(2)])
  expect(calls[0]!.user).not.toContain('UNADOPTED WORKING EDIT')
  expect(versionReads).not.toContain('episode_beatsheet-4')
  expect(versionReads).not.toContain('episode_screenplay-4')
  const refs = [...runtime.validation.rounds.values()][0]!.candidate?.inputRefs
  expect(refs).toContainEqual(expect.objectContaining({ id: 'episode_screenplay-2', revision: 1 }))
})
