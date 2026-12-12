import { expect, test } from 'bun:test'
import type { PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import { fakeScriptCheckpointCommitter } from '../../../test/doubles/screenwriting/fake-script-checkpoint-committer'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import type { ScriptModelGateway } from '../capability/model-gateway'
import { ScriptStepRunner } from '../engine/step-runner'
import { blankStage, episodeOutlineStage, episodeScriptStage, stageTemplates } from '../method-pack/stage-presets'
import { ScriptDocumentsService } from './script-documents.service'
import { ScriptStagesService } from './script-stages.service'
import { ScriptsService } from './scripts.service'
import { readScriptUserMessage } from '../capability/context-assembler'

/** A workflow built only from stage templates; the engine sees no roles. */
const setup = (stages: PlaybookStage[]) => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const calls: Array<{ stage: number; episode: number | null; references: Array<{ docType: string; episodeNumber?: number; content: string }> }> = []
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('No structured calls in free creation') },
    async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '好的。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
      await input.beforeCall?.()
      const packet = readScriptUserMessage(input.user)
      const episode = packet.outputs[0].episodeNumber as number | null
      calls.push({ stage: packet.execution.stage, episode, references: packet.readSections ?? [] })
      const value = `stage ${packet.execution.stage} ${episode ? `episode ${episode}` : 'whole work'}`
      await input.onDelta?.(value)
      return { value, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
    },
  }
  const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
  const playbook = resolveScriptPlaybook('en', { includeBuiltins: false, stageOrder: stages.map(stage => stage.stage), stages })
  const service = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway),
    { async resolve() { return playbook } }, fakeScriptCheckpointCommitter(repository, runtime))
  const scriptsWithPlaybook = new ScriptsService(repository, runtime, { async resolveForCreate() { return undefined }, async resolve() { return playbook } })
  const finish = async (accountId: string, scriptId: string, stage: number) => {
    for (let guard = 0; guard < 50; guard++) {
      await service.runStep({ accountId, scriptId, stage })
      const run = await service.advance({ accountId, scriptId, stage, decision: { decision: 'confirm' } })
      if (run.status === 'stage_done') return
    }
    throw new Error('Stage did not finish')
  }
  return { repository, runtime, service, scripts: scriptsWithPlaybook, calls, playbook, finish }
}

test('templates are ordinary stages: blank is whole-work, episode templates advance by episode', () => {
  const templates = stageTemplates('en', 7)
  expect(templates.blank.stage).toBe(7)
  expect(templates.blank.episodic).toBeUndefined()
  expect(templates.blank.preset).toBeUndefined()
  expect(templates.episode_outline).toMatchObject({ preset: 'episode_outline', episodic: { batchSize: 5, continuity: 3 } })
  expect(templates.episode_script).toMatchObject({ preset: 'episode_script', episodic: { batchSize: 1, continuity: 3 } })
  for (const stage of Object.values(templates)) expect(normalizeScriptStage(stage)).toEqual(stage)
})

test('a single whole-work stage is a complete work: it finishes, completes the script and exports one document', async () => {
  const f = setup([blankStage('en', 1, { title: 'Ad copy', docType: 'ad_copy', instruction: 'Write the ad.' })])
  const script = await f.scripts.create('author', undefined, { title: 'Ad', locale: 'en', initialInput: 'A coffee brand launch.' })
  expect(await f.service.start('author', script.id, 1)).toMatchObject({ status: 'running' })
  await f.finish('author', script.id, 1)
  expect((await f.scripts.get('author', script.id)).status).toBe('completed')
  const exported = await f.scripts.export('author', script.id, 1)
  expect(exported).toMatchObject({ kind: 'document', content: 'stage 1 whole work' })
  expect((await f.scripts.overview('author', script.id)).stages).toEqual([expect.objectContaining({ title: 'Ad copy', status: 'stage_done' })])
})

test('without an outline stage the script stage asks for the episode count and delivers every episode', async () => {
  const f = setup([blankStage('en', 1, { title: 'Synopsis', docType: 'synopsis_package' }), episodeScriptStage('en', 2)])
  const script = await f.scripts.create('author', undefined, { title: 'No outlines', locale: 'en', initialInput: 'Two sisters.' })
  await f.service.start('author', script.id, 1)
  await f.finish('author', script.id, 1)
  expect(await f.service.start('author', script.id, 2)).toMatchObject({ status: 'awaiting_gate' })
  await f.service.submitGate({ accountId: 'author', scriptId: script.id, stage: 2, totalEpisodes: 3 })
  await f.finish('author', script.id, 2)
  // Episode three continues from the two adopted scripts before it and reads the whole-work synopsis.
  const third = f.calls.findLast(call => call.stage === 2 && call.episode === 3)!
  expect(third.references.map(reference => reference.content)).toEqual(expect.arrayContaining(['stage 1 whole work', 'stage 2 episode 1', 'stage 2 episode 2']))
  expect((await f.scripts.get('author', script.id)).status).toBe('completed')
  const exported = await f.scripts.export('author', script.id, 1)
  expect(exported.kind).toBe('episodes')
  if (exported.kind === 'episodes') expect(exported.episodes.map(episode => episode.content)).toEqual(['stage 2 episode 1', 'stage 2 episode 2', 'stage 2 episode 3'])
})

test('a later episodic stage reads the same episode of earlier episode stages and becomes the delivery', async () => {
  const storyboard = normalizeScriptStage({ ...blankStage('en', 5, { title: 'Storyboard', docType: 'storyboard_script' }), episodic: { batchSize: 2, resumeStep: 1, continuity: 0 } })
  const f = setup([episodeOutlineStage('en', 3), episodeScriptStage('en', 4), storyboard])
  const script = await f.scripts.create('author', undefined, { title: 'Boards', locale: 'en', initialInput: 'A heist.' })
  expect(await f.service.start('author', script.id, 3)).toMatchObject({ status: 'awaiting_gate' })
  await f.service.submitGate({ accountId: 'author', scriptId: script.id, stage: 3, totalEpisodes: 2 })
  await f.finish('author', script.id, 3)
  // The episode count was answered once: later episode stages start straight away.
  expect(await f.service.start('author', script.id, 4)).toMatchObject({ status: 'running', cursorFrom: 1, cursorTo: 1 })
  await f.finish('author', script.id, 4)
  expect((await f.scripts.get('author', script.id)).status).not.toBe('completed')
  expect(await f.service.start('author', script.id, 5)).toMatchObject({ status: 'running', cursorFrom: 1, cursorTo: 1 })
  await f.finish('author', script.id, 5)
  const boards = f.calls.filter(call => call.stage === 5)
  expect(boards.map(call => call.episode)).toEqual([1, 2])
  for (const call of boards) {
    const episodeReferences = call.references.filter(reference => reference.episodeNumber)
    expect(episodeReferences.length).toBeGreaterThan(0)
    expect(episodeReferences.every(reference => reference.episodeNumber === call.episode)).toBe(true)
  }
  expect((await f.scripts.get('author', script.id)).status).toBe('completed')
  const exported = await f.scripts.export('author', script.id, 1)
  if (exported.kind !== 'episodes') throw new Error('Expected an episodic delivery')
  expect(exported.episodes.map(episode => episode.content)).toEqual(['stage 5 episode 1', 'stage 5 episode 2'])
})

test('reopening an episodic stage requires choosing the episode, whatever template it came from', async () => {
  const storyboard = normalizeScriptStage({ ...blankStage('en', 1, { title: 'Shots', docType: 'shot_list' }), episodic: { batchSize: 1, resumeStep: 1, continuity: 0 } })
  const f = setup([storyboard])
  const script = await f.scripts.create('author', undefined, { title: 'Reopen', locale: 'en', initialInput: 'A chase.' })
  await f.service.start('author', script.id, 1)
  await f.service.submitGate({ accountId: 'author', scriptId: script.id, stage: 1, totalEpisodes: 1 })
  await f.finish('author', script.id, 1)
  await expect(f.service.reopen({ accountId: 'author', scriptId: script.id, stage: 1, toStep: 1 })).rejects.toMatchObject({ code: 'SCRIPT_REOPEN_EPISODE_REQUIRED' })
  expect(await f.service.reopen({ accountId: 'author', scriptId: script.id, stage: 1, toStep: 1, episodeNumber: 1 })).toMatchObject({ status: 'running', cursorFrom: 1 })
})
