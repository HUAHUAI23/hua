/** Auto-write (docs/design/script-episode-serial §3): server-driven episodes, retries, pauses and review marks. */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { fakeScriptCheckpointCommitter } from '../../../test/doubles/screenwriting/fake-script-checkpoint-committer'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import type { ScriptModelGateway } from '../capability/model-gateway'
import { ScriptStepRunner } from '../engine/step-runner'
import { shortDramaSkeleton } from '../method-pack/free-creation'
import { ScriptDocumentsService } from './script-documents.service'
import { ScriptStagesService, drainScriptAutoContinuations, scriptAutoWriteTiming } from './script-stages.service'
import { ScriptsService } from './scripts.service'
import { readScriptUserMessage } from '../capability/context-assembler'

const accountId = 'author'
const original = { ...scriptAutoWriteTiming }
beforeEach(() => { scriptAutoWriteTiming.retryDelaysMs = [1, 1, 1]; scriptAutoWriteTiming.pollMs = 1 })
afterEach(() => { Object.assign(scriptAutoWriteTiming, original) })

const setup = async (totalEpisodes = 4) => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const written: number[] = []
  let replies = 0
  /** Fails a call for the given episode while it returns true. */
  let fail: (episode: number) => boolean = () => false
  let beforeCall: (episode: number) => Promise<void> = async () => {}
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Creative work must not request structured data') },
    async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) { replies++; return { value: '回复', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } } }
      await input.beforeCall?.()
      const episode = readScriptUserMessage(input.user).outputs[0].episodeNumber as number
      await beforeCall(episode)
      if (fail(episode)) throw new Error('fetch failed: connection reset')
      written.push(episode)
      const value = `第 ${episode} 集细纲`
      await input.onDelta?.(value)
      return { value, usage: { promptTokens: 100, completionTokens: 40, cachedTokens: 0 } }
    },
  }
  const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
  const playbook = resolveScriptPlaybook('zh-Hans', { stages: shortDramaSkeleton('zh-Hans') })
  const stages = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway),
    { async resolve() { return playbook } }, fakeScriptCheckpointCommitter(repository, runtime))
  const script = await scripts.create(accountId, undefined, { initialInput: '刀客护送大小姐回京。', title: '连写', locale: 'zh-Hans' })
  await stages.start(accountId, script.id, 3)
  await stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes })
  const scope = { accountId, scriptId: script.id, stage: 3 }
  const outlines = async () => {
    const episodes = await repository.listEpisodes(accountId, script.id)
    const docs = await repository.listDocumentSummaries({ accountId, scriptId: script.id })
    return episodes.map(episode => docs.find(doc => doc.docType === 'episode_beatsheet' && doc.episodeId === episode.id))
  }
  const summaries = () => runtime.messages.filter(message => message.body.type === 'system' && message.body.code === 'SCRIPT_AUTO_WRITE_SUMMARY')
    .map(message => message.body.type === 'system' ? message.body.params : undefined)
  return { repository, runtime, stages, script, scope, written, outlines, summaries, replies: () => replies,
    failWhen: (next: typeof fail) => { fail = next }, before: (next: typeof beforeCall) => { beforeCall = next } }
}

test('auto-write writes the requested episodes in order, adopts each for review and says so once', async () => {
  const f = await setup()
  await f.stages.startAutoWrite({ ...f.scope, toEpisode: 3 })
  await drainScriptAutoContinuations()
  const run = (await f.runtime.findStageRun(accountId, f.script.id, 3))!
  expect(run).toMatchObject({ status: 'running', cursorFrom: 4, cursorTo: 4 })
  expect(run.autoWrite).toBeUndefined()
  expect(f.written).toEqual([1, 2, 3])
  const outlines = await f.outlines()
  for (const doc of outlines.slice(0, 3)) {
    expect(doc?.finalizedVersion).toBeDefined()
    expect(doc?.autoAdoptedVersion).toBe(doc?.finalizedVersion)
  }
  expect(outlines[3]?.finalizedVersion).toBeUndefined()
  // No conversation reply per step: one deterministic line for the run.
  expect(f.replies()).toBe(0)
  expect(f.summaries()).toEqual([{ count: 3, from: 1, to: 3 }])
  // Reading an episode clears its mark; amending it later is an ordinary adoption.
  await f.stages.markReviewed(accountId, f.script.id, [outlines[0]!.id])
  expect((await f.outlines())[0]?.autoAdoptedVersion).toBeUndefined()
})

test('a broken connection retries on its own and loses no written episode', async () => {
  const f = await setup()
  let failures = 0
  f.failWhen(episode => episode === 2 && failures++ < 2)
  await f.stages.startAutoWrite({ ...f.scope, toEpisode: 3 })
  await drainScriptAutoContinuations()
  expect(f.written).toEqual([1, 2, 3])
  expect((await f.outlines()).slice(0, 3).every(doc => doc?.autoAdoptedVersion && doc.autoAdoptedVersion === doc.finalizedVersion)).toBe(true)
  expect((await f.runtime.findStageRun(accountId, f.script.id, 3))?.autoWrite).toBeUndefined()
  expect(f.summaries()).toEqual([{ count: 3, from: 1, to: 3 }])
})

test('retries used up pause the run with what it wrote; continuing resumes where it stopped', async () => {
  const f = await setup()
  let down = true
  f.failWhen(episode => episode === 2 && down)
  await f.stages.startAutoWrite({ ...f.scope, toEpisode: 3 })
  await drainScriptAutoContinuations()
  const paused = (await f.runtime.findStageRun(accountId, f.script.id, 3))!
  expect(paused.autoWrite).toMatchObject({ status: 'paused', pauseReason: 'failed', written: [1], failure: { episodeNumber: 2 } })
  expect(paused.cursorFrom).toBe(2)
  expect((await f.outlines())[0]?.autoAdoptedVersion).toBeDefined()
  expect(f.summaries()).toEqual([expect.objectContaining({ count: 1, from: 1, to: 1, reason: 'failed', episode: 2 })])
  down = false
  await f.stages.startAutoWrite({ ...f.scope, toEpisode: 3 })
  await drainScriptAutoContinuations()
  expect(f.written).toEqual([1, 2, 3])
  expect((await f.runtime.findStageRun(accountId, f.script.id, 3))?.autoWrite).toBeUndefined()
  expect(f.summaries().at(-1)).toEqual({ count: 3, from: 1, to: 3 })
})

test('a run whose worker went silent is taken over', async () => {
  const f = await setup()
  await f.runtime.writeAutoWrite({ ...f.scope, timestamp: new Date().toISOString(),
    value: { from: 1, toEpisode: 2, status: 'running', written: [], retries: 0, owner: 'gone-worker', heartbeatAt: '2026-01-01T00:00:00.000Z' } })
  expect(await f.stages.resumeAutoWrites(new Date().toISOString())).toBe(1)
  await drainScriptAutoContinuations()
  expect(f.written).toEqual([1, 2])
  expect((await f.runtime.findStageRun(accountId, f.script.id, 3))?.autoWrite).toBeUndefined()
})

test('stopping lets the episode under way finish its step and writes nothing more', async () => {
  const f = await setup()
  f.before(async episode => { if (episode === 2) await f.stages.stopAutoWrite(accountId, f.script.id, 3) })
  await f.stages.startAutoWrite({ ...f.scope, toEpisode: 4 })
  await drainScriptAutoContinuations()
  expect(f.written).toEqual([1, 2])
  const run = (await f.runtime.findStageRun(accountId, f.script.id, 3))!
  expect(run.autoWrite).toBeUndefined()
  expect(run).toMatchObject({ cursorFrom: 2, status: 'awaiting_checkpoint' })
  expect((await f.outlines())[1]?.finalizedVersion).toBeUndefined()
  expect(f.summaries()).toEqual([expect.objectContaining({ count: 1, reason: 'stopped' })])
})

test('while auto-write runs the author waits to run, confirm or reopen the stage', async () => {
  const f = await setup()
  await f.runtime.writeAutoWrite({ ...f.scope, timestamp: new Date().toISOString(),
    value: { from: 1, toEpisode: 2, status: 'running', written: [], retries: 0, owner: 'other-replica', heartbeatAt: new Date().toISOString() } })
  await expect(f.stages.runStep(f.scope)).rejects.toMatchObject({ code: 'SCRIPT_AUTO_WRITE_ACTIVE' })
  await expect(f.stages.advance({ ...f.scope, decision: { decision: 'confirm' } })).rejects.toMatchObject({ code: 'SCRIPT_AUTO_WRITE_ACTIVE' })
  await expect(f.stages.reopen({ ...f.scope, toStep: 1, episodeNumber: 1 })).rejects.toMatchObject({ code: 'SCRIPT_AUTO_WRITE_ACTIVE' })
  expect(f.written).toEqual([])
})
