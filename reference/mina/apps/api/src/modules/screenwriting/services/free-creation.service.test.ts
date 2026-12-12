import { normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import { fakeScriptCheckpointCommitter } from '../../../test/doubles/screenwriting/fake-script-checkpoint-committer'
import { shortDramaSkeleton as blankFreeCreationStages } from '../method-pack/free-creation'
import { expect,test } from 'bun:test'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import type { ScriptModelGateway } from '../capability/model-gateway'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import { ScriptStepRunner } from '../engine/step-runner'
import { ScriptDocumentsService } from './script-documents.service'
import { ScriptsService } from './scripts.service'
import { ScriptStagesService } from './script-stages.service'
import { readScriptUserMessage } from '../capability/context-assembler'

const setup = (guided = false) => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const calls: Array<{ outputs: Array<{ docType: string; sectionId: string; episodeNumber: number | null }>; upstream: string; readSections: Array<{ content: string }> }> = []
  let omitLast = false
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Creative work must not request structured data') },
    async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
      await input.beforeCall?.()
      const packet = readScriptUserMessage(input.user) as (typeof calls)[number]; calls.push(packet)
      expect(packet.outputs).toHaveLength(1)
      const target = packet.outputs[0]!
      const value = omitLast && target.episodeNumber === 2 ? '' : `第 ${target.episodeNumber} 集的自由正文\n## 作者自己的标题 [custom]\n人物：沈拂衣\n$schema 也可以作为故事的一部分。`
      await input.onDelta?.(value)
      return { value, usage: { promptTokens: 100, completionTokens: 40, cachedTokens: 0 } }
    },
  }
  const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
  const playbook = resolveScriptPlaybook('zh-Hans', guided ? {} : { stages: blankFreeCreationStages('zh-Hans') })
  playbook.stages.at(-1)!.episodic!.batchSize = 2
  const batch = (size: number) => { playbook.stages.at(-2)!.episodic!.batchSize = size }
  const stages = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway), { async resolve() { return playbook } }, fakeScriptCheckpointCommitter(repository, runtime))
  return { repository, runtime, documents, scripts, stages, calls, playbook, batch, omit: () => { omitLast = true }, resume: () => { omitLast = false } }
}

test('free outlines allocate every episode without preparation or markers; scripts use adopted outline versions', async () => {
  const f = setup(), accountId = 'author'
  const script = await f.scripts.create(accountId, undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: '自由创作', locale: 'zh-Hans' })
  f.batch(2)
  await f.stages.start(accountId, script.id, 3)
  await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 3 })
  const slots = await f.repository.listEpisodes(accountId, script.id)
  expect(slots.map(item => item.number)).toEqual([1, 2, 3])
  expect((await f.repository.listDocuments({ accountId, scriptId: script.id })).every(item => item.content === '' && item.contentFormat === 'freeform')).toBe(true)
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
  // Episodes move one at a time, whatever the method's batch size.
  const next = await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  expect(next).toMatchObject({ cursorFrom: 2, cursorTo: 2, status: 'running' })
  const early = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })
  expect(early.find(item => item.episodeId === slots[0]!.id)?.finalizedVersion).toBeDefined()
  expect(early.find(item => item.episodeId === slots[2]!.id)?.finalizedVersion).toBeUndefined()
  for (let episode = 2; episode <= 3; episode++) {
    await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
    await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  }
  const outlines = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })
  const first = outlines.find(item => item.episodeId === slots[0]!.id)!
  expect(first.finalizedVersion).toBe(first.version)
  await f.documents.save({ accountId, documentId: first.id, expectedVersion: first.version, content: '尚未采用的新细纲' })
  await f.stages.start(accountId, script.id, 4)
  const beforeScreenplays = f.calls.length
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 4 })
  const screenplayCalls = f.calls.slice(beforeScreenplays)
  expect(screenplayCalls.map(call => call.outputs[0]?.episodeNumber)).toEqual([1])
  for (const call of screenplayCalls) {
    const slot = slots[call.outputs[0]!.episodeNumber! - 1]!
    const adopted = outlines.find(item => item.episodeId === slot.id)!
    const readContent = call.readSections.map(item => item.content).join('\n')
    expect(readContent).toContain(adopted.content)
    expect(readContent).not.toContain('尚未采用的新细纲')
  }
  await f.stages.advance({ accountId, scriptId: script.id, stage: 4, decision: { decision: 'confirm' } })
  const bodies = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' })
  expect(bodies.filter(item => item.finalizedVersion === item.version)).toHaveLength(1)
  // Each script is based on its own episode's adopted outline, and that basis is what sync follows.
  expect(bodies.find(item => item.episodeId === slots[0]!.id)?.basisRefs?.[first.id]).toBe(first.version)
  expect(bodies.find(item => item.episodeId === slots[0]!.id)?.basisRefs?.[outlines.find(item => item.episodeId === slots[1]!.id)!.id]).toBeUndefined()
  const exported = await f.scripts.export(accountId, script.id, 1, 1)
  expect(exported.content).toContain('## 作者自己的标题 [custom]')
  expect(exported.content).toContain('$schema')
  const count = f.calls.length
  // Defaults include available timeline results; an absent optional result
  // does not invent a hidden requirement outside the selected references.
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 4 })
  expect(f.calls).toHaveLength(count + 1)
  expect((await f.repository.listEpisodes(accountId, script.id)).map(item => item.id)).toEqual(slots.map(item => item.id))
})

test('an empty outline fails its episode without a partial draft or losing its slot', async () => {
  const f = setup(), accountId = 'author'
  const script = await f.scripts.create(accountId, undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: '完整批次', locale: 'zh-Hans' })
  f.batch(3)
  await f.stages.start(accountId, script.id, 3)
  await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 3 })
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
  await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  f.omit()
  await expect(f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })).rejects.toThrow()
  const slots = await f.repository.listEpisodes(accountId, script.id)
  expect(slots).toHaveLength(3)
  const second = (await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })).find(item => item.episodeId === slots[1]!.id)!
  expect(second.content).toBe('')
})

test('a failed episode retries on its own and leaves the adopted episodes before it untouched', async () => {
  const f = setup(), accountId = 'author'
  const script = await f.scripts.create(accountId, undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: '恢复稿件', locale: 'zh-Hans' })
  f.batch(3)
  await f.stages.start(accountId, script.id, 3)
  await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 3 })
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
  await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  f.omit()
  await expect(f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })).rejects.toThrow()
  const first = (await f.stages.checks(accountId, script.id, 3)).round!
  expect(first.targetTasks.map(task => [task.episodeNumber, task.status])).toEqual([[2, 'failed']])
  const firstCalls = f.calls.length
  f.resume()
  await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'revise', notes: '' } })
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
  const next = (await f.stages.checks(accountId, script.id, 3)).round!
  expect(next.id).not.toBe(first.id)
  expect(next.targetTasks.every(task => task.status === 'complete')).toBe(true)
  expect(f.calls.slice(firstCalls).map(call => call.outputs[0]!.episodeNumber)).toEqual([2])
  expect(next.tokensUsed).toBe(140)
  await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
  await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
  const documents = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })
  expect(documents.filter(doc => doc.finalizedVersion === doc.version)).toHaveLength(3)
})

test('episode workflows run with custom stage IDs and no whole-work stages', async () => {
  const f = setup(), accountId = 'author'
  f.batch(1)
  f.playbook.stages = f.playbook.stages.slice(-2).map((stage, index) => ({ ...stage, stage: index ? 57 : 42 }))
  const script = await f.scripts.create(accountId, undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: '自定义方法', locale: 'zh-Hans' })
  await f.stages.start(accountId, script.id, 42)
  await f.stages.submitGate({ accountId, scriptId: script.id, stage: 42, totalEpisodes: 1 })
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 42 })
  expect(await f.stages.advance({ accountId, scriptId: script.id, stage: 42, decision: { decision: 'confirm' } })).toMatchObject({ status: 'stage_done' })
  await f.stages.start(accountId, script.id, 57)
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 57 })
  expect(f.calls.at(-1)?.readSections.map(item => item.content).join("\n")).toContain('作者自己的标题')
  expect(await f.stages.advance({ accountId, scriptId: script.id, stage: 57, decision: { decision: 'confirm' } })).toMatchObject({ status: 'stage_done' })
  const outline = (await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' }))[0]!
  expect((await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' }))[0]?.basisRefs?.[outline.id]).toBe(outline.finalizedVersion)
})

test('guided workflow preserves 23 steps and adopts outlines and scripts only at each episode final step', async () => {
  const f = setup(true), accountId = 'guided-author'
  expect(f.playbook.stages.map(stage => stage.steps.length)).toEqual([5, 6, 6, 6])
  const script = await f.scripts.create(accountId, undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: '逐步创作', locale: 'zh-Hans' })
  for (const stage of f.playbook.stages.slice(0, 2)) {
    await f.stages.start(accountId, script.id, stage.stage)
    for (const step of stage.steps) {
      await f.stages.runStep({ accountId, scriptId: script.id, stage: stage.stage })
      const run = await f.stages.advance({ accountId, scriptId: script.id, stage: stage.stage, decision: { decision: 'confirm' } })
      expect(run.status).toBe(step === stage.steps.at(-1) ? 'stage_done' : 'running')
    }
  }
  f.batch(2)
  await f.stages.start(accountId, script.id, 3)
  await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 3 })
  for (const episode of [1, 2, 3]) for (let step = 1; step <= 6; step++) {
    const before = (await f.runtime.findStageRun(accountId, script.id, 3))!
    expect(before).toMatchObject({ cursorFrom: episode, cursorTo: episode, step })
    await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
    await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
    const outlines = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })
    const episodes = await f.repository.listEpisodes(accountId, script.id)
    for (const ep of episodes.filter(ep => ep.number === episode)) {
      const doc = outlines.find(doc => doc.episodeId === ep.id)!
      expect(doc.finalizedVersion === doc.version).toBe(step === 6)
    }
  }
  await f.stages.start(accountId, script.id, 4)
  for (const episode of [1, 2, 3]) {
    expect(await f.runtime.findStageRun(accountId, script.id, 4)).toMatchObject({ step: 1, cursorFrom: episode, cursorTo: episode })
    for (let step = 1; step <= 6; step++) {
      await f.stages.runStep({ accountId, scriptId: script.id, stage: 4 })
      expect(f.calls.at(-1)!.outputs.map(item => item.docType)).toEqual([step === 6 ? 'episode_screenplay' : 'step_result'])
      await f.stages.advance({ accountId, scriptId: script.id, stage: 4, decision: { decision: 'confirm' } })
      const docs = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' })
      expect(docs.filter(doc => doc.finalizedVersion === doc.version)).toHaveLength(step === 6 ? episode : episode - 1)
    }
  }
  expect(await f.runtime.findStageRun(accountId, script.id, 4)).toMatchObject({ status: 'stage_done', cursorFrom: 3, cursorTo: 3 })
  const owned = (await f.repository.listDocuments({ accountId, scriptId: script.id }))
    .filter(document => f.playbook.stages.at(-1)!.deliverable.some(section => section.docType === document.docType))
  expect(owned).toHaveLength(3)
  expect(owned.every(document => document.finalizedVersion === document.version)).toBe(true)
})

test('later preparation uses the adopted earlier draft while preserving newer unadopted edits', async () => {
  const f = setup(), accountId = 'author', now = new Date().toISOString()
  const script = await f.scripts.create(accountId, undefined, { initialInput: '作者想写一段回乡故事。', title: '资料版本', locale: 'zh-Hans' })
  const synopsis = await f.repository.createDocument({ accountId, scriptId: script.id, id: 'synopsis', docType: 'synopsis_package', title: '梗概', content: '已采用的回乡故事', versionId: 'synopsis-v1', timestamp: now })
  await f.repository.finalizeDocument({ accountId, documentId: synopsis.id, timestamp: now })
  await f.documents.save({ accountId, documentId: synopsis.id, expectedVersion: synopsis.version, content: '还没采用的宇宙大战' })
  await f.stages.start(accountId, script.id, 2)
  await f.stages.runStep({ accountId, scriptId: script.id, stage: 2 })
  expect(f.calls.at(-1)?.readSections.map(item => item.content).join("\n")).toContain('已采用的回乡故事')
  expect(f.calls.at(-1)?.readSections.map(item => item.content).join("\n")).not.toContain('还没采用的宇宙大战')
  expect((await f.repository.findDocument(accountId, synopsis.id))?.content).toBe('还没采用的宇宙大战')
})

test('the final screenplay checkpoint ignores inherited materials that no workflow step writes', async () => {
  const f = setup(true), accountId = 'author', timestamp = new Date().toISOString()
  const definition = f.playbook.stages.at(-1)!
  // Existing saved methods can override all six steps while retaining the newer default deliverables.
  Object.assign(definition, normalizeScriptStage({ ...definition, steps: definition.steps.map(step => ({ ...step,
    writes: [{ docType: 'episode_screenplay', sectionId: 'sec_body', scope: 'cursor_each', mode: 'transform' }] })) }))
  definition.episodic!.batchSize = 1
  const script = await f.scripts.create(accountId, undefined, { initialInput: '回乡寻找失散的姐妹。', title: '最后一集', locale: 'zh-Hans' })
  await f.repository.updateScript({ accountId, scriptId: script.id, totalEpisodes: 3, timestamp })
  await f.scripts.materializeEpisodes(accountId, script.id)
  const episodes = await f.repository.listEpisodes(accountId, script.id)
  for (const episode of episodes) {
    const outline = await f.repository.createDocument({ accountId, scriptId: script.id, episodeId: episode.id,
      docType: 'episode_beatsheet', id: `outline-${episode.number}`, title: `第${episode.number}集细纲`, content: '已采用的细纲', versionId: `outline-version-${episode.number}`, timestamp })
    await f.repository.finalizeDocument({ accountId, documentId: outline.id, timestamp })
  }
  // Preserve an old empty slot and an author-written reference; neither is an output of this method.
  for (const [index, content] of ['', '作者保留的参考方案'].entries()) await f.repository.createDocument({ accountId, scriptId: script.id,
    id: `legacy-plan-${index}`, docType: index ? 'episode_character_plan' : 'episode_writing_plan', title: '旧规划文档', content,
    versionId: `legacy-plan-version-${index}`, timestamp })
  await f.stages.start(accountId, script.id, 4)
  for (let episode = 1; episode <= 3; episode++) for (let step = 1; step <= 6; step++) {
    await f.stages.runStep({ accountId, scriptId: script.id, stage: 4 })
    const confirmed = await f.stages.advance({ accountId, scriptId: script.id, stage: 4, decision: { decision: 'confirm' } })
    expect(confirmed.status).toBe(episode === 3 && step === 6 ? 'stage_done' : 'running')
  }
  const scripts = await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' })
  expect(scripts).toHaveLength(3)
  expect(scripts.every(document => document.finalizedVersion === document.version)).toBe(true)
  expect((await f.scripts.get(accountId, script.id)).status).toBe('completed')
  expect((await f.repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_visual_plan' }))).toHaveLength(0)
  for (const id of ['legacy-plan-0', 'legacy-plan-1']) expect((await f.repository.findDocument(accountId, id))?.finalizedVersion).toBeUndefined()
  expect((await f.repository.findDocument(accountId, 'legacy-plan-1'))?.content).toBe('作者保留的参考方案')
})
