import { describe,expect,test } from 'bun:test'

import type { ScriptModelGateway,ScriptStreamingModelInput,ScriptStructuredModelInput } from '../capability/model-gateway'
import { ScriptStepRunner } from '../engine/step-runner'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import { FakeScreenwritingPlaybooksRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-playbooks.repository'
import { ScriptPlaybooksService } from './script-playbooks.service'
import { ScriptDocumentsService } from './script-documents.service'
import { ScriptsService } from './scripts.service'
import { ScriptStagesService, drainScriptAutoContinuations } from './script-stages.service'
import { fakeScriptCheckpointCommitter } from '../../../test/doubles/screenwriting/fake-script-checkpoint-committer'
import { ScriptAttachmentService } from '../script-attachments'
import { FakeAttachmentTextRepository } from '../../../test/doubles/media/fake-attachment-text.repository'
import { MediaObjectSchema } from '@mina/contracts/modules/media/media-object'
import { readScriptUserMessage } from '../capability/context-assembler'

class StaticGateway implements ScriptModelGateway {
  readonly inputs: Array<ScriptStructuredModelInput<unknown> | ScriptStreamingModelInput> = []
  fail = false
  beforeCall?: () => Promise<void>
  constructor(private readonly value: unknown) {}
  async extractStructuredData<T>(input: ScriptStructuredModelInput<T>) {
    this.inputs.push(input as ScriptStructuredModelInput<unknown>)
    await this.beforeCall?.()
    if (this.fail) throw new Error('model unavailable')
    const parsed = input.schema.safeParse(this.value)
    return {
      usage: { cachedTokens: 0, completionTokens: 10, promptTokens: 20 },
      value: parsed.success ? parsed.data : input.schema.parse({ activate: [], reason: 'No optional module.' }),
    }
  }
  async generateCreativeText(input: ScriptStreamingModelInput) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
    await input.beforeCall?.()
    this.inputs.push(input)
    await this.beforeCall?.()
    if (this.fail) throw new Error('model unavailable')
    const target = readScriptUserMessage(input.user).outputs[0]
    const patches = (this.value as { patches: Array<{ docType: string; sectionId: string; replacement: string }> }).patches
    // Intermediate steps own their text; a fixture's stage-result patch stands in for it.
    const value = (patches.find(patch => patch.docType === target.docType && patch.sectionId === target.sectionId)
      ?? (target.docType === 'step_result' ? patches.find(patch => patch.sectionId === target.sectionId) : undefined))?.replacement ?? ''
    return { value, usage: { cachedTokens: 0, completionTokens: 10, promptTokens: 20 } }
  }
}

const setup = (modelValue: unknown) => {
  const repository = new FakeScreenwritingRepository()
  const runtime = new FakeScreenwritingRuntimeRepository()
  const documents = new ScriptDocumentsService(repository)
  const scripts = new ScriptsService(repository, runtime)
  const gateway = new StaticGateway(modelValue)
  const runner = new ScriptStepRunner(runtime, documents, gateway)
  const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner)
  return { documents, gateway, repository, runner, runtime, scripts, stages }
}

describe('ScriptStagesService', () => {
  test('changing the account default does not update or mark a bound script stage outdated', async () => {
    const repository = new FakeScreenwritingRepository()
    const runtime = new FakeScreenwritingRuntimeRepository()
    const documents = new ScriptDocumentsService(repository)
    const playbooks = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
    const [system] = await playbooks.list('account-a', 'en', true)
    const scripts = new ScriptsService(repository, runtime, playbooks)
    const stages = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, new StaticGateway({ patches: [], report: { sections: [], title: 'Unused' } })), playbooks)
    const script = await scripts.create('account-a', undefined, { locale: 'en', title: 'Bound method' })
    await stages.start('account-a', script.id, 1)
    const other = await playbooks.create('account-a', { description: '', mode: 'blank', name: 'Other', locale: 'en' })
    await playbooks.setDefault('account-a', other.id)

    expect((await runtime.findStageRun('account-a', script.id, 1))?.playbookId).toBe(system!.id)
    await stages.start('account-a', script.id, 2)
    expect((await runtime.findStageRun('account-a', script.id, 2))?.playbookId).toBe(system!.id)
  })

  test('revision conversations follow their immutable request and step, not the latest messages', async () => {
    const { scripts, stages, runtime } = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: 'A complete manuscript.' }] })
    const script = await scripts.create('account-a', undefined, { locale: 'en', title: 'Conversation ownership', initialInput: 'A premise.' })
    await stages.start('account-a', script.id, 1)
    const scope = { accountId: 'account-a', scriptId: script.id, stage: 1 }
    const first = await stages.runStep({ ...scope, requestId: 'request-original', note: 'Keep the opening.' })
    const originalId = first.stageRun.pendingStepRunId!
    await stages.advance({ ...scope, decision: { decision: 'revise', deferMessage: true, notes: 'Change the ending.' } })
    await stages.runStep({ ...scope, requestId: 'request-later', note: 'Change the ending.' })
    const conversation = await stages.stepConversation('account-a', script.id, originalId)
    expect(conversation.items.filter(message => message.role === 'user').map(message => message.body.type === 'text' && message.body.text)).toEqual(['Keep the opening.'])
    expect(conversation.items.some(message => message.stepRunId === originalId && message.body.type === 'step_report')).toBe(true)
    expect(JSON.stringify(conversation)).not.toContain('Change the ending.')
    await expect(stages.stepConversation('another-account', script.id, originalId)).rejects.toThrow()
    expect(await runtime.listStepMessages('account-a', 'different-script', originalId)).toEqual([])
  })

  test('stage openings explain each stage without generating and keep the episode gate separate', async () => {
    const { scripts, stages, runtime, gateway } = setup({ patches: [] })
    const script = await scripts.create('account-a', undefined, { locale: 'zh-Hans', title: 'Stage openings' })
    for (const stage of [1, 2, 3]) await stages.start('account-a', script.id, stage)
    const firstRun = await runtime.findStageRun('account-a', script.id, 1)
    expect(await stages.start('account-a', script.id, 1)).toMatchObject({ id: firstRun?.id })
    await stages.submitGate({ accountId: 'account-a', scriptId: script.id, stage: 3, totalEpisodes: 5 })
    await stages.start('account-a', script.id, 4)
    const openings = runtime.messages.filter(message => message.body.type === 'system' && message.body.code === 'SCRIPT_STAGE_OPENING')
    expect(openings).toHaveLength(4)
    expect(new Set(openings.map(message => message.body.type === 'system' && message.body.text)).size).toBe(4)
    expect(openings[2]!.body).toMatchObject({ text: expect.stringContaining('确认总集数') })
    const thirdStageMessages = runtime.messages.filter(message => message.sessionId === openings[2]!.sessionId)
    expect(thirdStageMessages.slice(0, 2).map(message => message.body.type)).toEqual(['system', 'gate'])
    expect(gateway.inputs).toHaveLength(0)
  })

  test('stage openings preserve configured text and fall back without revealing model instructions', async () => {
    const { repository, runtime, documents, scripts, runner } = setup({ patches: [] })
    const playbook = resolveScriptPlaybook('en')
    playbook.stages[0]!.openingMessage = 'Develop your premise. Send an idea or click Run.'
    playbook.stages[1]!.openingMessage = ' '
    playbook.stages[1]!.instruction = 'PRIVATE MODEL INSTRUCTION'
    const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner, { async resolve() { return playbook } })
    const script = await scripts.create('account-a', undefined, { locale: 'en', title: 'Configured openings' })
    await stages.start('account-a', script.id, 1)
    await stages.start('account-a', script.id, 2)
    expect(runtime.messages[0]!.body).toMatchObject({ code: 'SCRIPT_STAGE_OPENING', text: playbook.stages[0]!.openingMessage })
    expect(runtime.messages[1]!.body).toMatchObject({ text: expect.stringContaining(playbook.stages[1]!.title!) })
    expect(JSON.stringify(runtime.messages)).not.toContain('PRIVATE MODEL INSTRUCTION')
  })

  test('an explicit regeneration key bypasses saved target reuse and remains available for a failed retry', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: 'Completed target.' }] })
    const { scripts, stages, runtime, gateway } = fixture
    const script = await scripts.create('account-a', undefined, { initialInput: 'A source premise.', locale: 'en', title: 'Fresh generation' })
    await stages.start('account-a', script.id, 1)
    const original = gateway.generateCreativeText.bind(gateway)
    let calls = 0
    gateway.generateCreativeText = async input => {
      if (input.trace.callId?.startsWith('reply_')) return original(input)
      calls++
      const result = await original(input)
      if (calls === 1) { await input.onComplete?.(result); throw new Error('Trace unavailable after saving target') }
      return result
    }
    const scope = { accountId: 'account-a', scriptId: script.id, stage: 1 }
    await expect(stages.runStep(scope)).rejects.toThrow()
    await stages.advance({ ...scope, decision: { decision: 'revise', notes: 'Regenerate', deferMessage: true } })
    const result = await stages.runStep({ ...scope, generationKey: 'explicit-new-generation' })
    expect(calls).toBe(2)
    expect((await runtime.validation.read('account-a', result.stageRun.id)).round?.generationKey).toBe('explicit-new-generation')
  })
  test('failed generation persists original text and images for retry, then later steps exclude those attachments', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: 'A complete new manuscript.' }] })
    const { repository, runtime, documents, scripts, runner, gateway } = fixture
    const content = new TextEncoder().encode('ATTACHMENT REFERENCE'), image = new Uint8Array([137, 80, 78, 71])
    const media: ConstructorParameters<typeof ScriptAttachmentService>[0] = {
      async getReadyMediaObject(accountId, id) { return MediaObjectSchema.parse({ id, accountId, status: 'ready', kind: id === 'image' ? 'image' : 'file', byteSize: id === 'image' ? image.length : content.length,
        mimeType: id === 'image' ? 'image/png' : 'text/plain', bucket: 'test', storageKey: id, url: id, origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) },
      async readBody(_accountId, id) { return id === 'image' ? image : content }, async createReadUrl() { return 'preview' },
    }
    const attachmentTexts = new FakeAttachmentTextRepository({ findById: (accountId, id) => media.getReadyMediaObject(accountId, id) })
    const attachments = new ScriptAttachmentService(media, attachmentTexts)
    const service = new ScriptStagesService(repository, runtime, documents, scripts, runner, undefined, undefined, undefined, undefined, attachments)
    const script = await scripts.create('account-a', undefined, { initialInput: 'A source premise.', locale: 'en', title: 'Attachments' })
    await service.start('account-a', script.id, 1)
    gateway.fail = true
    const scope = { accountId: 'account-a', scriptId: script.id, stage: 1 }
    await expect(service.runStep({ ...scope, note: 'Use these references.', attachments: [{ mediaObjectId: 'text', name: 'notes.txt' }, { mediaObjectId: 'image', name: 'scene.png' }] })).rejects.toThrow()
    const failed = (await runtime.listStageRuns('account-a', script.id))[0]!
    const round = (await runtime.validation.read('account-a', failed.id)).round!
    expect(round.attachments?.map(item => item.kind)).toEqual(['text', 'image'])
    expect(round.attachments?.[0]?.text).toBeUndefined()
    expect(round.attachments?.[0]?.textRef?.characters).toBe('ATTACHMENT REFERENCE'.length)
    const message = runtime.messages.find(message => message.body.type === 'text' && message.body.text === 'Use these references.')!
    expect(message.body).toMatchObject({ inputScope: { stage: 1, step: 1 }, attachments: round.attachments })
    gateway.fail = false
    await service.advance({ ...scope, decision: { decision: 'revise', notes: 'Retry' } })
    await service.runStep({ ...scope, note: round.userNotes!, attachments: round.attachments! })
    const modelInput = gateway.inputs.filter(input => input.trace.purpose === 'creative').at(-1) as ScriptStreamingModelInput
    expect(modelInput.images?.[0]?.data).toEqual(image)
    expect(readScriptUserMessage(modelInput.user).attachments[0].text).toBe('ATTACHMENT REFERENCE')
    expect(readScriptUserMessage(modelInput.user).attachments[0]).not.toHaveProperty('textRef')
    expect(await service.attachmentText('account-a', script.id, message.id, 0)).toEqual({ text: 'ATTACHMENT REFERENCE' })
    await service.advance({ ...scope, decision: { decision: 'confirm' } })
    await service.runStep(scope)
    const later = gateway.inputs.filter(input => input.trace.purpose === 'creative').at(-1) as ScriptStreamingModelInput
    expect(later.images).toBeUndefined()
    expect(later.user).not.toContain('ATTACHMENT REFERENCE')
    const previous = (await runtime.listStageRuns('account-a', script.id))[0]!
    await service.advance({ ...scope, decision: { decision: 'revise', notes: 'Invalid attachment', deferMessage: true } })
    const pending = structuredClone((await runtime.listStageRuns('account-a', script.id))[0]!)
    await expect(service.runStep({ ...scope, expectedStateRevision: previous.stateRevision!, note: 'Stale attachment request', attachments: [{ mediaObjectId: 'text', name: 'notes.txt', contentHash: '0'.repeat(64) }] })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_STATE_CONFLICT' })
    expect((await runtime.listStageRuns('account-a', script.id))[0]).toEqual(pending)
    await expect(service.runStep({ ...scope, note: 'Invalid attachment', attachments: [{ mediaObjectId: 'text', name: 'notes.txt', contentHash: '0'.repeat(64) }] })).rejects.toMatchObject({ code: 'SCRIPT_ATTACHMENT_CHANGED' })
    expect((await runtime.listStageRuns('account-a', script.id))[0]).toMatchObject({ status: 'awaiting_checkpoint', pendingStepRunId: previous.pendingStepRunId })
  })
  test('a draft saved before trace failure remains reusable after a service restart', async () => {
    const draft = '姐妹找到母亲留下的信，却发现信是昨天写的。'
    const { scripts, stages, runtime, gateway, repository, documents } = setup({ patches: [
      { docType: 'synopsis_package', sectionId: 'sec_body', replacement: draft },
    ] })
    const script = await scripts.create('account-a', undefined, { initialInput: '姐妹寻找失踪的母亲。', locale: 'zh-Hans', title: 'Trace recovery' })
    await stages.start('account-a', script.id, 1)
    const generate = gateway.generateCreativeText.bind(gateway)
    let manuscriptCalls = 0
    gateway.generateCreativeText = async input => {
      const result = await generate(input)
      if (!input.trace.callId?.startsWith('reply_')) {
        manuscriptCalls++
        await input.onComplete?.(result)
        throw new Error('trace persistence failed after draft completed')
      }
      return result
    }
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })).rejects.toThrow()
    const failed = (await runtime.findStageRun('account-a', script.id, 1))!
    expect((await runtime.validation.read('account-a', failed.id)).round?.targetTasks[0]).toMatchObject({ status: 'complete', content: draft })
    const restarted = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway))
    const resumed = await restarted.advance({ accountId: 'account-a', scriptId: script.id, stage: 1, decision: {
      decision: 'revise', notes: '重试未完成稿件', requestId: 'retry-trace', expectedStateRevision: failed.stateRevision!, expectedPendingStepRunId: null,
    } })
    const result = await restarted.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, expectedStateRevision: resumed.stateRevision! })
    expect(result.stageRun.status).toBe('awaiting_checkpoint')
    expect(manuscriptCalls).toBe(1)
    expect((await runtime.validation.read('account-a', failed.id)).round?.targetTasks[0]?.reusedFromId).toBeDefined()
  })
  for (const failureAt of [6, 8, 10]) for (const originalNote of [undefined, '保留结尾，补充人物动作。'])
  for (const changeRequest of originalNote && failureAt === 8 ? [false, true] : [false]) {
    test(`legacy batch retry after episode ${failureAt} fails; notes=${Boolean(originalNote)}, changed=${changeRequest}`, async () => {
      const { repository, runtime, documents, scripts, stages, gateway } = setup({ patches: [] })
      const timestamp = new Date().toISOString()
      const script = await scripts.create('account-a', undefined, { initialInput: '姐妹寻找失踪的母亲。', locale: 'zh-Hans', title: 'Batch retry' })
      await repository.updateScript({ accountId: 'account-a', scriptId: script.id, totalEpisodes: 10, timestamp })
      await repository.createEpisodes({ accountId: 'account-a', timestamp,
        episodes: Array.from({ length: 10 }, (_, index) => ({ id: `episode-${index + 1}`, number: index + 1, scriptId: script.id, title: `第${index + 1}集` })) })
      const session = await runtime.ensureSession({ accountId: 'account-a', id: 'batch-session', scriptId: script.id, stage: 3, timestamp })
      await runtime.createStageRun({ accountId: 'account-a', id: 'batch-run', scriptId: script.id, sessionId: session.id,
        stage: 3, cursorFrom: 6, cursorTo: 10, status: 'running', timestamp })
      await runtime.updateStageRun({ accountId: 'account-a', scriptId: script.id, stage: 3, step: 5, timestamp })
      let interrupted = false
      const calls: number[] = [], inputs: string[] = []
      gateway.generateCreativeText = async input => {
        if (input.trace.callId?.startsWith('reply_')) return { value: '已补全本批次。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
        await input.beforeCall?.()
        const episode = readScriptUserMessage(input.user).outputs[0].episodeNumber as number
        calls.push(episode); inputs.push(input.user)
        if (!interrupted && episode === failureAt) {
          interrupted = true
          await input.onDelta?.('未完成片段，不能作为完整稿复用')
          throw new Error('provider unavailable')
        }
        const value = `第${episode}集：姐妹沿线索找到新的证人。`
        await input.onDelta?.(value)
        return { value, usage: { promptTokens: 20, completionTokens: 10, cachedTokens: 0 } }
      }
      const scope = { accountId: 'account-a', scriptId: script.id, stage: 3 }
      await expect(stages.runStep({ ...scope, ...(originalNote ? { note: originalNote } : {}) })).rejects.toMatchObject({ code: 'SCRIPT_AI_STEP_FAILED' })
      const failed = (await runtime.findStageRun('account-a', script.id, 3))!
      const previous = (await runtime.validation.read('account-a', failed.id)).round!
      expect(previous.userNotes).toBe(originalNote)
      // A legacy batch is written in episode order: the episodes before the failure are finished, later ones wait.
      expect(previous.targetTasks.filter(task => task.status === 'complete')).toHaveLength(failureAt - 6)
      expect(previous.targetTasks.find(task => task.episodeNumber === failureAt)).toMatchObject({ status: 'failed', content: '未完成片段，不能作为完整稿复用' })
      expect(repository.proposals.size).toBe(0)

      // A new service instance reads the durable request, as a reloaded workbench does.
      const restarted = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway))
      const resumed = await restarted.advance({ ...scope, decision: { decision: 'revise', notes: '重试未完成的稿件，保留原有创作要求。',
        requestId: 'resume-batch', expectedStateRevision: failed.stateRevision!, expectedPendingStepRunId: null } })
      const result = await restarted.runStep({ ...scope, expectedStateRevision: resumed.stateRevision!,
        ...(changeRequest ? { note: '改写结尾。' } : previous.userNotes ? { note: previous.userNotes } : {}) })
      expect(result.stageRun).toMatchObject({ status: 'awaiting_checkpoint', step: 5, cursorFrom: 6, cursorTo: 10 })
      // Unchanged input resumes at the failed episode; a changed request rewrites the whole batch.
      const retried = changeRequest ? [6, 7, 8, 9, 10] : Array.from({ length: 11 - failureAt }, (_, index) => failureAt + index)
      const first = Array.from({ length: failureAt - 5 }, (_, index) => 6 + index)
      expect(calls).toEqual([...first, ...retried])
      const retryInput = inputs[first.length + retried.indexOf(failureAt)]
      if (changeRequest) expect(inputs[failureAt - 6]).not.toBe(retryInput)
      else expect(inputs[failureAt - 6]).toBe(retryInput)
      expect(inputs.join('')).not.toContain('重试未完成的稿件')
      const current = (await runtime.validation.read('account-a', failed.id)).round!
      expect(current.targetTasks.filter(task => task.reusedFromId)).toHaveLength(changeRequest ? 0 : failureAt - 6)
      expect(current.tokensUsed).toBe(retried.length * 30)
      expect(current.targetTasks.every(task => task.status === 'complete' && !task.content.includes('未完成片段'))).toBe(true)
      expect(repository.proposals.size).toBe(5)
      expect(runtime.events.filter(event => event.payload.phase === 'target_failed').map(event => event.payload.episodeNumber)).toEqual([failureAt])
    })
  }
  for (const failure of [false, true]) test(`completed steps automatically collect characters after durable delivery; optional failure=${failure}`, async () => {
    const { repository, runtime, documents, scripts, runner } = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: '阿雨走进故事。' }] })
    const seen: string[] = []
    const cast = { async list() { return [] }, async syncStep(_account: string, _script: string, id: string) {
      const proposals = [...repository.proposals.values()]
      expect(proposals.some(proposal => proposal.sourceStepRunId === id && proposal.proposedContent.includes('阿雨'))).toBe(true)
      seen.push(id)
      if (failure) throw new Error('optional cast unavailable')
    } }
    const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner, undefined, undefined, undefined, cast)
    const script = await scripts.create('account-a', undefined, { initialInput: '阿雨是一名旅人。', locale: 'zh-Hans', title: 'Characters' })
    await stages.start('account-a', script.id, 1)
    const result = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(seen).toEqual([result.stageRun.pendingStepRunId!])
    expect(result.stageRun.status).toBe('awaiting_checkpoint')
    expect(repository.proposals.size).toBe(1)
  })

  test('a slow character extraction does not hold manuscript delivery or checkpoint adoption open', async () => {
    const { repository, runtime, documents, scripts, runner } = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: '阿雨走进故事。' }] })
    let release!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    let indexingFinished = false
    const cast = { async list() { return [] }, async syncStep() {
      await waiting
      indexingFinished = true
      throw new Error('optional provider rejection after delivery')
    } }
    const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner, undefined, undefined, undefined, cast)
    const script = await scripts.create('account-a', undefined, { initialInput: '旅人', locale: 'zh-Hans', title: 'Async characters' })
    await stages.start('account-a', script.id, 1)
    try {
      const result = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
      expect(result.stageRun.status).toBe('awaiting_checkpoint')
      expect(indexingFinished).toBe(false)
      expect(repository.proposals.size).toBe(1)
      const adopted = await stages.advance({ accountId: 'account-a', scriptId: script.id, stage: 1, decision: { decision: 'confirm' } })
      expect(adopted.step).toBe(2)
      expect(indexingFinished).toBe(false)
    } finally { release(); await waiting }
  })

  test('character cards are for browsing: a step reads only its selected references and the author material', async () => {
    const { repository, runtime, documents, scripts, runner, gateway } = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: '新的梗概。' }] })
    // The cast holds cards the author can browse; generation never asks for them.
    const cast = { async syncStep() {}, async list() { return [
      { status: 'accepted', name: '作者决定的人物甲' },
      { status: 'candidate', name: '本稿提取人物乙' },
      { status: 'candidate', name: '来源过时人物丙', sourceChanged: true },
      { status: 'candidate', name: '身份不明人物丁', uncertainty: '同名' },
      { status: 'dismissed', name: '已移除人物戊' },
    ] } }
    const stages = new ScriptStagesService(repository, runtime, documents, scripts, runner, undefined, undefined, undefined, cast)
    const script = await scripts.create('account-a', undefined, { initialInput: '新故事', locale: 'zh-Hans', title: 'References' })
    await stages.start('account-a', script.id, 1)
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    const request = gateway.inputs.map(input => input.user).join('\n')
    expect(request).toContain('新故事')
    for (const name of ['作者决定的人物甲', '本稿提取人物乙', '来源过时人物丙', '身份不明人物丁', '已移除人物戊']) expect(request).not.toContain(name)
  })
  test('an explicit retry starts a new round after a runtime failure without losing the old budget', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_body',
      replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: 重试稿件' }], report: { sections: [], title: 'Retry' } })
    const { scripts, stages, runtime, gateway } = fixture
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Retry' })
    await stages.start('account-a', script.id, 1)
    gateway.fail = true
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })).rejects.toThrow()
    const failed = (await runtime.findStageRun('account-a', script.id, 1))!
    const previous = (await runtime.validation.read('account-a', failed.id)).round!
    expect(previous).toMatchObject({ status: 'paused', attemptsUsed: 1 })
    const calls = gateway.inputs.length
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })).rejects.toMatchObject({ code: 'SCRIPT_GENERATION_ROUND_PAUSED' })
    expect(gateway.inputs).toHaveLength(calls)
    const resumed = await stages.advance({ accountId: 'account-a', scriptId: script.id, stage: 1,
      decision: { decision: 'revise', notes: '重试当前步骤', requestId: 'retry-current-step', expectedStateRevision: failed.stateRevision!, expectedPendingStepRunId: null } })
    expect(resumed).toMatchObject({ step: 1, status: 'running' })
    expect(resumed.generationRoundId).toBeUndefined()
    expect(resumed.pauseReason).toBeUndefined()
    gateway.fail = false
    const result = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, expectedStateRevision: resumed.stateRevision! })
    expect(result.stageRun.status).toBe('awaiting_checkpoint')
    const current = (await runtime.validation.read('account-a', failed.id)).round!
    expect(current.id).not.toBe(previous.id)
    expect(current.attemptsUsed).toBe(1)
    expect(previous).toMatchObject({ status: 'paused', attemptsUsed: 1 })
  })
  test('a saved candidate recovers without generation and retains its original base across a manual document edit', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_body',
      replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: 已生成稿件' }],
      report: { sections: [], title: 'Saved draft' } })
    const { repository, runtime, scripts, stages, gateway } = fixture
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Recovery' })
    await stages.start('account-a', script.id, 1)
    const createProposal = repository.createDocumentProposal.bind(repository)
    repository.createDocumentProposal = async () => { throw new Error('proposal store unavailable') }
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })).rejects.toThrow()
    const failed = (await runtime.findStageRun('account-a', script.id, 1))!
    const state = await runtime.validation.read('account-a', failed.id)
    expect(state.round).toMatchObject({ candidate: { status: 'pending' }, tokensUsed: 30, attemptsUsed: 1 })
    expect(failed.pendingStepRunId).toBeUndefined()
    repository.createDocumentProposal = createProposal
    const document = (await repository.findDocumentSlot({ accountId: 'account-a', scriptId: script.id, docType: 'synopsis_package' }))!
    await fixture.documents.save({ accountId: 'account-a', documentId: document.id, expectedVersion: document.version,
      content: `${document.content}\n手工补充，必须保留。` })
    gateway.fail = true
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, expectedStateRevision: failed.stateRevision! - 1 })).rejects.toThrow()
    const recovered = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, expectedStateRevision: failed.stateRevision! })
    expect(recovered.stageRun).toMatchObject({ status: 'awaiting_checkpoint', pendingStepRunId: state.round!.lastStepRunId! })
    const [proposal] = [...repository.proposals.values()]
    expect(proposal?.baseVersion).toBe(1)
    expect(proposal?.proposedContent).toContain('已生成稿件')
    expect(proposal?.proposedContent).not.toContain('手工补充')
    expect((await repository.findDocument('account-a', document.id))?.content).toContain('手工补充')
    const messageCount = runtime.messages.length, eventCount = runtime.events.length
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(repository.proposals.size).toBe(1)
    expect(runtime.messages).toHaveLength(messageCount)
    expect(runtime.events).toHaveLength(eventCount)
    expect(gateway.inputs).toHaveLength(1)
  })
  test('starts S1 with independent document skeletons, runs a step, and waits for explicit confirmation', async () => {
    const { repository, scripts, stages } = setup({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [{ content: 'ok', id: 'diagnosis', title: 'Diagnosis' }], title: 'Step 1' },
    })
    const script = await scripts.create('account-a', 'user-a', { initialInput: 'A revenge story', locale: 'zh-Hans', title: 'A' })
    const started = await stages.start('account-a', script.id, 1)
    expect(started.status).toBe('running')
    // The stage result plus one independent text per intermediate step.
    expect((await repository.listDocuments({ accountId: 'account-a', scriptId: script.id })).map((item) => item.docType).sort())
      .toEqual(['step_result', 'step_result', 'step_result', 'step_result', 'synopsis_package'])
    const result = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(result.stageRun.status).toBe('awaiting_checkpoint')
    const advanced = await stages.advance({
      accountId: 'account-a', decision: { decision: 'confirm' }, scriptId: script.id, stage: 1,
    })
    expect(advanced).toMatchObject({ status: 'running', step: 2 })
    // Step one wrote its own text; the stage result stays untouched until the last step.
    const own = await repository.findDocumentSlot({ accountId: 'account-a', docType: 'step_result', scriptId: script.id, ownerStage: 1, ownerStepId: 'step_1_1' })
    expect(own).toMatchObject({ actorType: 'ai', version: 2 })
    expect(own?.content).toContain('audience: 掌控者型')
    expect(await repository.findDocumentSlot({ accountId: 'account-a', docType: 'synopsis_package', scriptId: script.id })).toMatchObject({ version: 1, content: '' })
  })

  test('a complete delivery auto checkpoint commits its draft and advances without a human action', async () => {
    const fixture = setup({
      patches: [{
        docType: 'synopsis_package', episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [], title: 'Automatic' },
    })
    const base = resolveScriptPlaybook('zh-Hans')
    const configured = {
      ...base,
      stages: base.stages.map((stage) => stage.stage === 1 ? {
        ...stage,
        steps: stage.steps.map((step) => step.no === 1 ? { ...step, checkpoint: 'auto_if_ready' as const } : step),
      } : stage),
    }
    const stages = new ScriptStagesService(
      fixture.repository, fixture.runtime, fixture.documents, fixture.scripts, fixture.runner,
      { resolve: async () => configured },
    )
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Auto' })
    await stages.start('account-a', script.id, 1)
    const result = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(result.stageRun).toMatchObject({ pendingStepRunId: undefined, status: 'running', step: 2 })
    expect(await fixture.repository.findDocumentSlot({ accountId: 'account-a', docType: 'step_result', scriptId: script.id, ownerStage: 1, ownerStepId: 'step_1_1' }))
      .toMatchObject({ version: 2 })
  })

  test('maps a duplicate running request to a conflict without calling the model', async () => {
    const fixture = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Duplicate' })
    const stageRun = await fixture.stages.start('account-a', script.id, 1)
    await fixture.runtime.createOrFindStepRun({
      accountId: 'account-a', attempt: 0, cursorFrom: 0, cursorTo: 0, id: 'already-running',
      modelTier: 'main', moduleFingerprints: {}, moduleKeys: [], stage: 1,
      stageInstructionHash: 'hash', stageRunId: stageRun.id, step: 1, timestamp: new Date().toISOString(),
    })

    await expect(fixture.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 }))
      .rejects.toMatchObject({ code: 'SCRIPT_STEP_ALREADY_RUNNING', status: 409 })
    expect(fixture.gateway.inputs).toHaveLength(0)
  })

  test('S3 gate stores 40 episodes and creates one beatsheet document per episode', async () => {
    const { repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Forty' })
    const timestamp = new Date().toISOString()
    const session = await runtime.ensureSession({ accountId: 'account-a', id: 's2-session', scriptId: script.id, stage: 2, timestamp })
    await runtime.createStageRun({
      accountId: 'account-a', id: 's2-run', scriptId: script.id, sessionId: session.id, stage: 2,
      status: 'stage_done', timestamp,
    })
    const started = await stages.start('account-a', script.id, 3)
    expect(started.status).toBe('awaiting_gate')
    const gated = await stages.submitGate({
      accountId: 'account-a', scriptId: script.id, stage: 3, totalEpisodes: 40,
    })
    expect(gated).toMatchObject({ cursorFrom: 1, cursorTo: 1, status: 'running', step: 1 })
    expect(await repository.listEpisodes('account-a', script.id)).toHaveLength(40)
    // Episode results are created episode by episode, as the stage reaches them.
    expect(await repository.listDocuments({ accountId: 'account-a', docType: 'episode_beatsheet', scriptId: script.id })).toHaveLength(1)
    await expect(stages.submitGate({
      accountId: 'account-a', scriptId: script.id, stage: 3, totalEpisodes: 41,
    })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_INVALID_TRANSITION' })
  })

  test('S3 accepts a short project at the service gate', async () => {
    for (const totalEpisodes of [1, 6]) {
      const { repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
      const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: `Episodes ${totalEpisodes}` })
      const timestamp = new Date().toISOString()
      await runtime.ensureSession({ accountId: 'account-a', id: 's2-session', scriptId: script.id, stage: 2, timestamp })
      await runtime.createStageRun({ accountId: 'account-a', id: 's2-run', scriptId: script.id, sessionId: 's2-session', stage: 2, status: 'stage_done', timestamp })
      await stages.start('account-a', script.id, 3)
      const gated = await stages.submitGate({ accountId: 'account-a', scriptId: script.id, stage: 3, totalEpisodes })
      expect(gated).toMatchObject({ cursorFrom: 1, cursorTo: 1, status: 'running' })
      expect(await repository.listEpisodes('account-a', script.id)).toHaveLength(totalEpisodes)
      expect(await repository.listDocuments({ accountId: 'account-a', scriptId: script.id, docType: 'episode_beatsheet' })).toHaveLength(1)
    }
  })

  test('revision feedback is persisted once when the revised step starts immediately', async () => {
    const { documents, gateway, repository, runtime, scripts, stages } = setup({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [{ content: 'ok', id: 'diagnosis', title: 'Diagnosis' }], title: 'Step 1' },
    })
    const script = await scripts.create('account-a', 'user-a', { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Revision' })
    await stages.start('account-a', script.id, 1)
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    const firstProposal = [...repository.proposals.values()][0]!
    const manuallyEdited = firstProposal.proposedContent + '\n人工补充的人物约束'
    await documents.saveProposalDraft({
      accountId: 'account-a',
      content: manuallyEdited,
      documentId: firstProposal.documentId,
      expectedUpdatedAt: firstProposal.updatedAt,
      proposalId: firstProposal.id,
    })
    await stages.advance({
      accountId: 'account-a', decision: { decision: 'revise', notes: '把受众再收窄' }, scriptId: script.id, stage: 1,
    })
    await stages.runStep({ accountId: 'account-a', note: '把受众再收窄', scriptId: script.id, stage: 1 })
    const stepInputs = gateway.inputs.map((input) => readScriptUserMessage(input.user) as {
      currentSections?: Array<{ content: string }>
    }).filter((input) => input.currentSections)
    expect(stepInputs[1]?.currentSections?.[0]?.content).toContain('audience: 掌控者型')
    expect(stepInputs[1]?.currentSections?.[0]?.content).toContain('人工补充的人物约束')
    expect([...repository.proposals.values()][1]?.revisions?.[0]?.before).toBe(manuallyEdited)
    expect([...repository.proposals.values()][0]?.revisions?.[0]?.after).toBe(firstProposal.proposedContent)
    await stages.advance({
      accountId: 'account-a', decision: { decision: 'revise', notes: '第二次再调整语气' }, scriptId: script.id, stage: 1,
    })
    await stages.runStep({ accountId: 'account-a', note: '第二次再调整语气', scriptId: script.id, stage: 1 })
    expect(runtime.messages.filter((message) => message.body.type === 'text'
      && message.body.text === '把受众再收窄')).toHaveLength(1)
    expect([...runtime.stepRuns.values()]).toHaveLength(3)
    expect([...repository.proposals.values()].map((proposal) => proposal.status)).toEqual(['rejected', 'rejected', 'pending'])
  })

  test('custom choreography in a frozen snapshot is preserved at execution', async () => {
    const fixture = setup({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [], title: 'Legacy' },
    })
    const base = resolveScriptPlaybook('zh-Hans')
    const legacy = {
      ...base,
      fingerprint: 'legacy-fingerprint',
      stages: base.stages.map((stage) => stage.stage === 1 ? {
        ...stage,
        instruction: '[角色定义]\n保留角色。\n[全局控制总线与流式工作流]\n要求用户输入确认并进入下一步。',
      } : stage),
    }
    const stages = new ScriptStagesService(
      fixture.repository,
      fixture.runtime,
      fixture.documents,
      fixture.scripts,
      fixture.runner,
      { resolve: async () => legacy },
    )
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Legacy snapshot' })
    await stages.start('account-a', script.id, 1)
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    const system = fixture.gateway.inputs.find((input) => input.trace.purpose === 'creative')?.stableSystem ?? ''
    expect(system).toContain('[角色定义]\n保留角色。')
    expect(system).toContain('[全局控制总线与流式工作流]')
    expect(fixture.runtime.stageRuns.get(`account-a:${script.id}:1`)?.playbookSnapshot?.fingerprint)
      .toBe('legacy-fingerprint')
  })

  test('a failed revision restores the previous editable checkpoint draft', async () => {
    const fixture = setup({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [], title: 'First draft' },
    })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Retry' })
    await fixture.stages.start('account-a', script.id, 1)
    const first = await fixture.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    const checkpointRunId = first.stageRun.pendingStepRunId!
    await fixture.stages.advance({
      accountId: 'account-a',
      decision: { decision: 'revise', notes: '再调整一次' },
      scriptId: script.id,
      stage: 1,
    })
    fixture.gateway.fail = true
    await expect(fixture.stages.runStep({
      accountId: 'account-a', note: '再调整一次', scriptId: script.id, stage: 1,
    })).rejects.toMatchObject({ code: 'SCRIPT_AI_STEP_FAILED' })
    expect(await fixture.runtime.findStageRun('account-a', script.id, 1)).toMatchObject({
      pendingStepRunId: checkpointRunId,
      status: 'awaiting_checkpoint',
    })
    expect([...fixture.repository.proposals.values()][0]?.status).toBe('pending')
  })

  test('a duplicate revision request cannot restore the old checkpoint while its owner is generating', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_body',
      replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X' }], report: { sections: [], title: 'Draft' } })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Concurrent revision' })
    await fixture.stages.start('account-a', script.id, 1)
    const original = await fixture.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    await fixture.stages.advance({ accountId: 'account-a', scriptId: script.id, stage: 1, decision: { decision: 'revise', notes: '更简洁' } })
    let started!: () => void, release!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve }), wait = new Promise<void>((resolve) => { release = resolve })
    fixture.gateway.beforeCall = async () => { started(); await wait }
    fixture.gateway.fail = true
    const request = { accountId: 'account-a', scriptId: script.id, stage: 1, note: '更简洁' }
    const first = fixture.stages.runStep(request).catch((error: unknown) => error)
    await entered
    try {
      await expect(fixture.stages.runStep(request)).rejects.toMatchObject({ code: 'SCRIPT_STEP_ALREADY_RUNNING' })
      expect((await fixture.runtime.findStageRun('account-a', script.id, 1))?.status).toBe('running')
      expect([...fixture.runtime.stepRuns.values()].filter((step) => step.status === 'running')).toHaveLength(1)
    } finally { release() }
    expect(await first).toMatchObject({ code: 'SCRIPT_AI_STEP_FAILED' })
    expect(await fixture.runtime.findStageRun('account-a', script.id, 1)).toMatchObject({ status: 'awaiting_checkpoint', pendingStepRunId: original.stageRun.pendingStepRunId })
    const state = await fixture.runtime.validation.read('account-a', original.stageRun.id)
    expect(state.round?.attemptsUsed).toBe(1)
  })

  test('late revision cleanup cannot undo a newer stage transition', async () => {
    const fixture = setup({ patches: [{ docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_body',
      replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X' }], report: { sections: [], title: 'Draft' } })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Late cleanup' })
    await fixture.stages.start('account-a', script.id, 1)
    await fixture.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    await fixture.stages.advance({ accountId: 'account-a', scriptId: script.id, stage: 1, decision: { decision: 'revise', notes: '修改' } })
    const fail = fixture.runtime.failStepRun.bind(fixture.runtime)
    fixture.runtime.failStepRun = async (input) => {
      const failed = await fail(input)
      // Another operation wins after the runner's failure transaction, before
      // the service catches that failure. Cleanup must respect its new state.
      await fixture.runtime.updateStageRun({ accountId: 'account-a', scriptId: script.id, stage: 1, step: 2, status: 'running',
        generationRoundId: null, pendingStepRunId: null, timestamp: new Date().toISOString() })
      return failed
    }
    fixture.gateway.fail = true
    await expect(fixture.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, note: '修改' })).rejects.toMatchObject({ code: 'SCRIPT_AI_STEP_FAILED' })
    expect(await fixture.runtime.findStageRun('account-a', script.id, 1)).toMatchObject({ step: 2, status: 'running', pendingStepRunId: undefined })
  })

  test('injects the complete confirmed earlier step into the next creative step', async () => {
    const fixture = setup({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: 已确认卖点',
        sectionId: 'sec_body',
      }],
      report: { sections: [], title: 'Audience' },
    })
    const { gateway, scripts } = fixture
    // Confirmed step results are read through the checkpoint ledger.
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, scripts, fixture.runner, undefined,
      fakeScriptCheckpointCommitter(fixture.repository, fixture.runtime))
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'zh-Hans', title: 'Reads' })
    await stages.start('account-a', script.id, 1)
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    await stages.advance({
      accountId: 'account-a', decision: { decision: 'confirm' }, scriptId: script.id, stage: 1,
    })
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    // The confirmed earlier step reaches the next step whole, as a read-only reference.
    const volatile = readScriptUserMessage(gateway.inputs.at(-1)?.user ?? '{}') as {
      readSections?: Array<{ content: string; sectionId: string }>
    }
    expect(volatile.readSections).toContainEqual(expect.objectContaining({
      content: expect.stringContaining('已确认卖点'),
      sectionId: 'sec_body',
    }))
  })

  test('a started stage keeps its resolved method snapshot while later stages can use a new binding', async () => {
    const repository = new FakeScreenwritingRepository()
    const runtime = new FakeScreenwritingRuntimeRepository()
    const documents = new ScriptDocumentsService(repository)
    const scripts = new ScriptsService(repository, runtime)
    const gateway = new StaticGateway({
      patches: [{
        docType: 'synopsis_package',
        episodeNumber: null,
        replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
        sectionId: 'sec_body',
      }],
      report: { sections: [], title: 'Snapshot' },
    })
    const original = resolveScriptPlaybook('en')
    const originalM01 = original.modules.find((module) => module.key === 'M01')!
    let selected = original
    const stages = new ScriptStagesService(
      repository,
      runtime,
      documents,
      scripts,
      new ScriptStepRunner(runtime, documents, gateway),
      { resolve: async () => selected },
    )
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Snapshot' })
    const started = await stages.start('account-a', script.id, 1)
    selected = resolveScriptPlaybook('en', { modules: [{ ...originalM01, body: 'A later edit.' }] })
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(runtime.stageRuns.get(`account-a:${script.id}:1`)?.playbookSnapshot?.fingerprint)
      .toBe(original.fingerprint)
    expect([...runtime.stepRuns.values()][0]?.moduleFingerprints.M01).toBe(originalM01.fingerprint)
    expect(started.playbookVersionTag).toBe(original.fingerprint)
    // Status-only writes (candidate recovery, checkpoint commits) return no method
    // body; automatic confirmation must still use the pinned version.
    const { playbookSnapshot: _omitted, ...statusOnly } = runtime.stageRuns.get(`account-a:${script.id}:1`)!
    const resolved = await (stages as unknown as { playbookForRun(accountId: string, script: unknown, run: unknown): Promise<{ fingerprint: string }> })
      .playbookForRun('account-a', script, statusOnly)
    expect(resolved.fingerprint).toBe(original.fingerprint)
  })

  test('reconciles a persisted running step after an interrupted worker', async () => {
    const { runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Interrupted' })
    const timestamp = '2026-01-01T00:00:00.000Z'
    const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-old', scriptId: script.id, stage: 1, timestamp })
    const stageRun = await runtime.createStageRun({ accountId: 'account-a', id: 'stage-old', scriptId: script.id, sessionId: session.id, stage: 1, status: 'running', timestamp })
    const { stepRun } = await runtime.createOrFindStepRun({
      accountId: 'account-a', attempt: 0, cursorFrom: 0, cursorTo: 0, id: 'step-old', modelTier: 'main',
      moduleFingerprints: {}, moduleKeys: [], stage: 1, stageInstructionHash: 'hash', stageRunId: stageRun.id, step: 1, timestamp,
    })
    expect(await stages.reconcileStepRuns('2026-01-01T00:01:00.000Z')).toBe(1)
    expect(runtime.stepRuns.get(stepRun.id)).toMatchObject({ errorCode: 'SCRIPT_STEP_INTERRUPTED', status: 'failed' })
    expect(runtime.messages.at(-1)?.body).toMatchObject({ code: 'SCRIPT_STEP_INTERRUPTED', type: 'system' })
    expect(runtime.events.at(-1)?.type).toBe('step.interrupted')
  })

  test('reopen preserves current documents and marks replaced AI runs as superseded', async () => {
    const { documents, repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Reopen' })
    const stageRun = await stages.start('account-a', script.id, 1)
    const synopsis = (await repository.findDocumentSlot({
      accountId: 'account-a', docType: 'synopsis_package', scriptId: script.id,
    }))!
    await documents.save({
      accountId: 'account-a', content: `${synopsis.content}\ncurrent text`,
      documentId: synopsis.id, expectedVersion: synopsis.version,
    })
    const timestamp = new Date().toISOString()
    for (const step of [1, 2]) {
      const { stepRun: run } = await runtime.createOrFindStepRun({
        accountId: 'account-a', attempt: 0, cursorFrom: 0, cursorTo: 0, id: `old-step-${step}`,
        modelTier: 'main', moduleFingerprints: {}, moduleKeys: [], stage: 1,
        stageInstructionHash: 'hash', stageRunId: stageRun.id, step, timestamp,
      })
      await runtime.updateStepRun({
        accountId: 'account-a', finishedAt: timestamp, status: 'succeeded', stepRunId: run.id,
      })
    }
    await runtime.updateStageRun({
      accountId: 'account-a', scriptId: script.id, stage: 1, status: 'stage_done', step: 5, timestamp,
    })
    const reopened = await stages.reopen({
      accountId: 'account-a', scriptId: script.id, stage: 1, toStep: 1,
    })
    expect(reopened).toMatchObject({ status: 'running', step: 1 })
    expect(reopened.reopenedFromVersion).toBeUndefined()
    expect(await repository.findDocument('account-a', synopsis.id))
      .toMatchObject({ content: expect.stringContaining('current text'), version: 2 })
    expect([...runtime.stepRuns.values()].map((run) => run.status)).toEqual(['superseded', 'superseded'])
  })

  test('S3 normal reopen targets the selected episode', async () => {
    const { repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Batch reopen' })
    const timestamp = new Date().toISOString()
    await repository.updateScript({ accountId: 'account-a', scriptId: script.id, timestamp, totalEpisodes: 20 })
    await repository.createEpisodes({
      accountId: 'account-a',
      episodes: Array.from({ length: 20 }, (_, index) => ({
        id: `ep-${index + 1}`, number: index + 1, scriptId: script.id, title: `Episode ${index + 1}`,
      })),
      timestamp,
    })
    const session = await runtime.ensureSession({
      accountId: 'account-a', id: 's3-session', scriptId: script.id, stage: 3, timestamp,
    })
    await runtime.createStageRun({
      accountId: 'account-a', cursorFrom: 16, cursorTo: 20, id: 's3-run', scriptId: script.id,
      sessionId: session.id, stage: 3, status: 'stage_done', timestamp,
    })

    const reopened = await stages.reopen({
      accountId: 'account-a', episodeNumber: 7, scriptId: script.id, stage: 3, toStep: 1,
    })

    expect(reopened).toMatchObject({ cursorFrom: 7, cursorTo: 7, status: 'running', step: 1 })
  })

  test('a following stage holds an episode until the stage it follows adopts it, unless the author goes ahead', async () => {
    const { repository, scripts, stages, gateway, runtime } = setup({ patches: [{ docType: 'step_result', sectionId: 'sec_body', replacement: '本集创作规划。' }] })
    const script = await scripts.create('account-a', undefined, { initialInput: '姐妹寻找失踪的母亲。', locale: 'zh-Hans', title: 'Side by side' })
    await stages.start('account-a', script.id, 3)
    await stages.submitGate({ accountId: 'account-a', scriptId: script.id, stage: 3, totalEpisodes: 3 })
    await stages.start('account-a', script.id, 4)
    const scope = { accountId: 'account-a', scriptId: script.id, stage: 4 }
    await expect(stages.runStep(scope)).rejects.toMatchObject({ code: 'SCRIPT_EPISODE_UPSTREAM_PENDING', params: { stage: 3, episodes: '1' } })
    expect(gateway.inputs).toHaveLength(0)
    // Going ahead is the author's call: the step runs and its process names the outline it could not read.
    const ahead = await stages.runStep({ ...scope, proceedWithoutUpstream: true })
    expect(ahead.stageRun.status).toBe('awaiting_checkpoint')
    const started = runtime.events.find(event => event.type === 'step.started' && event.payload.stage === 4)
    expect(started?.payload.contextMisses).toContainEqual({ stage: 3, title: '分集细纲', episodeNumber: 1 })
    // A revision of the step continues what the author started; it is not held again.
    await stages.advance({ ...scope, decision: { decision: 'revise', deferMessage: true, notes: '加强开场。' } })
    await expect(stages.runStep({ ...scope, note: '加强开场。' })).resolves.toMatchObject({ stageRun: { status: 'awaiting_checkpoint' } })
    // The next episode is released as soon as its outline is adopted.
    await runtime.updateStageRun({ accountId: 'account-a', scriptId: script.id, stage: 4, status: 'running', step: 1, cursorFrom: 2, cursorTo: 2, pendingStepRunId: null, timestamp: new Date().toISOString() })
    await expect(stages.runStep(scope)).rejects.toMatchObject({ code: 'SCRIPT_EPISODE_UPSTREAM_PENDING', params: { episodes: '2' } })
    const episodes = await repository.listEpisodes('account-a', script.id)
    // The outline stage reaches episode 2 when it gets there; here it has written it.
    const outline = await repository.createDocument({ accountId: 'account-a', docType: 'episode_beatsheet', scriptId: script.id, id: 'outline-2',
      episodeId: episodes.find(episode => episode.number === 2)!.id, title: '第2集细纲', content: '第2集细纲：证人出现。', versionId: 'outline-2-v1', timestamp: new Date().toISOString() })
    await repository.finalizeDocument({ accountId: 'account-a', documentId: outline.id, timestamp: new Date().toISOString() })
    await expect(stages.runStep(scope)).resolves.toMatchObject({ stageRun: { status: 'awaiting_checkpoint' } })
    const second = readScriptUserMessage(gateway.inputs.filter(input => 'user' in input).at(-1)!.user) as { readSections?: Array<{ content: string; forEpisodes?: number[] }> }
    expect(second.readSections?.map(section => section.content)).toContain('第2集细纲：证人出现。')
    expect(JSON.stringify(second)).not.toContain('forEpisodes')
  })

  test('S3 and S4 needs_rebase reopen from the first affected cursor, side by side', async () => {
    const { repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Full rebase' })
    const timestamp = new Date().toISOString()
    await repository.updateScript({ accountId: 'account-a', scriptId: script.id, timestamp, totalEpisodes: 20 })
    await repository.createEpisodes({
      accountId: 'account-a',
      episodes: Array.from({ length: 20 }, (_, index) => ({
        id: `ep-${index + 1}`, number: index + 1, scriptId: script.id, title: `Episode ${index + 1}`,
      })),
      timestamp,
    })
    for (const stage of [3, 4]) {
      const session = await runtime.ensureSession({
        accountId: 'account-a', id: `s${stage}-session`, scriptId: script.id, stage, timestamp,
      })
      await runtime.createStageRun({
        accountId: 'account-a', cursorFrom: stage === 3 ? 16 : 20, cursorTo: 20,
        id: `s${stage}-run`, scriptId: script.id, sessionId: session.id,
        stage, status: 'needs_rebase', timestamp,
      })
    }

    const beats = await stages.reopen({
      accountId: 'account-a', episodeNumber: 17, scriptId: script.id, stage: 3, toStep: 1,
    })
    expect(beats).toMatchObject({ cursorFrom: 1, cursorTo: 1, status: 'running' })

    // Stages advance side by side: the scripts resume while the outlines are still being rewritten.
    const screenplay = await stages.reopen({
      accountId: 'account-a', scriptId: script.id, stage: 4, toStep: 1,
    })
    expect(screenplay).toMatchObject({ cursorFrom: 1, cursorTo: 1, status: 'running' })
  })

  test('historical reopen restores only the explicitly selected stage document', async () => {
    const { documents, repository, runtime, scripts, stages } = setup({ patches: [], report: { sections: [], title: 'unused' } })
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Exact restore' })
    await stages.start('account-a', script.id, 1)
    const synopsis = (await repository.findDocumentSlot({
      accountId: 'account-a', docType: 'synopsis_package', scriptId: script.id,
    }))!
    const bible = await repository.createDocument({ accountId: 'account-a', docType: 'story_bible', scriptId: script.id, id: 'independent-cast-notes', title: 'Notes', content: '角色自由资料', versionId: 'notes-v1', timestamp: new Date().toISOString() })
    await documents.save({
      accountId: 'account-a', content: `${synopsis.content}\nnew synopsis`,
      documentId: synopsis.id, expectedVersion: 1,
    })
    await documents.save({
      accountId: 'account-a', content: `${bible.content}\nnew bible`,
      documentId: bible.id, expectedVersion: 1,
    })
    const timestamp = new Date().toISOString()
    await runtime.updateStageRun({
      accountId: 'account-a', scriptId: script.id, stage: 1,
      status: 'stage_done', step: 5, timestamp,
    })
    const foreignScript = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', locale: 'en', title: 'Foreign document' })
    await stages.start('account-a', foreignScript.id, 1)
    const foreignSynopsis = (await repository.findDocumentSlot({
      accountId: 'account-a', docType: 'synopsis_package', scriptId: foreignScript.id,
    }))!
    await expect(stages.reopen({
      accountId: 'account-a', documentId: foreignSynopsis.id, scriptId: script.id,
      stage: 1, toStep: 1, toVersion: 1,
    })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_REOPEN_TARGET_INVALID' })

    // The stage result belongs to the step that writes it, so restoring it reopens that step.
    await expect(stages.reopen({
      accountId: 'account-a', documentId: synopsis.id, scriptId: script.id,
      stage: 1, toStep: 1, toVersion: 1,
    })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_REOPEN_TARGET_INVALID' })
    const reopened = await stages.reopen({
      accountId: 'account-a', documentId: synopsis.id, scriptId: script.id,
      stage: 1, toStep: 5, toVersion: 1,
    })

    expect(reopened).toMatchObject({ reopenedFromVersion: 1, status: 'running' })
    expect(await repository.findDocument('account-a', synopsis.id))
      .toMatchObject({ content: expect.not.stringContaining('new synopsis'), version: 3 })
    expect(await repository.findDocument('account-a', bible.id))
      .toMatchObject({ content: expect.stringContaining('new bible'), version: 2 })
  })
})

test('empty source asks for material before a model call; adding a seed makes the same step usable', async () => {
  const f = setup({ patches: [{ docType: 'synopsis_package', sectionId: 'sec_body', replacement: '自由稿件' }] })
  const script = await f.scripts.create('account-a', undefined, { locale: 'zh-Hans', title: '空白项目' })
  await f.stages.start('account-a', script.id, 1)
  await expect(f.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })).rejects.toMatchObject({ code: 'SCRIPT_CREATIVE_MATERIAL_REQUIRED' })
  expect(f.gateway.inputs).toHaveLength(0)
  const current = await f.scripts.get('account-a', script.id)
  await f.scripts.update('account-a', script.id, { initialInput: '失忆的快递员寻找自己的家。', expectedUpdatedAt: current.updatedAt })
  await f.stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
  expect(f.gateway.inputs.length).toBeGreaterThan(0)
})


describe('method orchestration at run time', () => {
  const manuscript = { patches: [{ docType: 'synopsis_package', episodeNumber: null, sectionId: 'sec_body',
    replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\nlogline: X' }], report: { sections: [], title: 'Run' } }
  const withStage1 = (change: (steps: ReturnType<typeof resolveScriptPlaybook>['stages'][number]['steps']) => ReturnType<typeof resolveScriptPlaybook>['stages'][number]['steps']) => {
    const base = resolveScriptPlaybook('zh-Hans')
    return { ...base, stages: base.stages.map(stage => stage.stage === 1 ? { ...stage, steps: change(stage.steps) } : stage) }
  }

  test('steps set to continue automatically run one after another on the server and stop where the author confirms', async () => {
    const fixture = setup(manuscript)
    const playbook = withStage1(steps => steps.map((step, index) => index < steps.length - 1 ? { ...step, checkpoint: 'auto_if_ready' as const } : step))
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, fixture.scripts, fixture.runner, { resolve: async () => playbook })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'Chain' })
    await stages.start('account-a', script.id, 1)
    const first = await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    expect(first.stageRun).toMatchObject({ status: 'running', step: 2 })
    await drainScriptAutoContinuations()
    const run = (await fixture.runtime.findStageRun('account-a', script.id, 1))!
    // The last step always waits for the author.
    expect(run).toMatchObject({ status: 'awaiting_checkpoint', step: playbook.stages[0]!.steps.length })
    expect(run.autoContinue).toBeUndefined()
    const toggles = fixture.runtime.events.filter(event => event.type === 'stage.auto_continue').map(event => event.payload.active)
    expect(toggles).toEqual([true, false])
    expect(fixture.runtime.messages.filter(message => message.body.type === 'system' && message.body.code === 'SCRIPT_STEP_AUTO_ADOPTED')).toHaveLength(playbook.stages[0]!.steps.length - 1)
  })

  test('stopping an automatic continuation lets the running step finish and starts nothing more', async () => {
    const fixture = setup(manuscript)
    const playbook = withStage1(steps => steps.map(step => ({ ...step, checkpoint: 'auto_if_ready' as const })))
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, fixture.scripts, fixture.runner, { resolve: async () => playbook })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'Stop' })
    await stages.start('account-a', script.id, 1)
    let stopped = false
    fixture.gateway.beforeCall = async () => {
      if (stopped || !(await fixture.runtime.findStageRun('account-a', script.id, 1))?.autoContinue) return
      stopped = true
      await stages.stopAutoContinue('account-a', script.id, 1)
    }
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    await drainScriptAutoContinuations()
    const run = (await fixture.runtime.findStageRun('account-a', script.id, 1))!
    expect(stopped).toBe(true)
    expect(run.status).toBe('running')
    expect(run.step).toBe(3)
    expect(run.autoContinue).toBeUndefined()
  })

  test('a step whose on-demand module has no conditions does not run until the method is fixed', async () => {
    const fixture = setup(manuscript)
    const playbook = withStage1(steps => steps.map((step, index) => index === 0 ? { ...step, mayActivate: ['M02'] } : step))
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, fixture.scripts, fixture.runner, { resolve: async () => playbook })
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'Not ready' })
    await stages.start('account-a', script.id, 1)
    await expect(stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 }))
      .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_NOT_READY', status: 409 })
    expect(fixture.gateway.inputs).toHaveLength(0)
  })

  test('a revision reads the author’s earlier requests to the step, without repeating the current one', async () => {
    const fixture = setup(manuscript)
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, fixture.scripts, fixture.runner,
      { resolve: async () => resolveScriptPlaybook('zh-Hans') }, fakeScriptCheckpointCommitter(fixture.repository, fixture.runtime))
    const script = await fixture.scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'History' })
    await stages.start('account-a', script.id, 1)
    const scope = { accountId: 'account-a', scriptId: script.id, stage: 1 }
    await stages.runStep({ ...scope, note: '保留结尾' })
    await stages.advance({ ...scope, decision: { decision: 'revise', deferMessage: true, notes: '加快节奏' } })
    await stages.runStep({ ...scope, note: '加快节奏' })
    const creative = fixture.gateway.inputs.filter(input => 'stableSystem' in input && input.trace.purpose === 'creative').map(input => readScriptUserMessage(input.user))
    expect(creative[0]!.priorNotes).toBeUndefined()
    expect(creative.at(-1)).toMatchObject({ userNotes: '加快节奏', priorNotes: ['保留结尾'] })
  })

  test('method edits are followed silently by active and new stages bound to the same package', async () => {
    const fixture = setup(manuscript)
    let current = resolveScriptPlaybook('zh-Hans')
    const playbooks = {
      resolveForCreate: async () => 'method-a',
      resolve: async () => ({ ...current, playbookId: 'method-a' }),
    }
    const scripts = new ScriptsService(fixture.repository, fixture.runtime, playbooks)
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, scripts, fixture.runner, playbooks,
      fakeScriptCheckpointCommitter(fixture.repository, fixture.runtime))
    const script = await scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'Latest' })
    const original = await stages.start('account-a', script.id, 1)
    const originalVersion = original.playbookVersionTag
    current = { ...withStage1(steps => steps.map((step, index) => index === 0 ? { ...step, instruction: '新的本步指导' } : step)), fingerprint: 'changed' }
    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })
    const creative = fixture.gateway.inputs.find(input => 'stableSystem' in input && input.trace.purpose === 'creative')
    expect(creative ? readScriptUserMessage(creative.user).stepText : '').toContain('新的本步指导')
    expect((await fixture.runtime.findStageRun('account-a', script.id, 1))?.playbookVersionTag).toBe('changed')
    expect(originalVersion).not.toBe('changed')

    await stages.start('account-a', script.id, 2)
    expect((await fixture.runtime.findStageRun('account-a', script.id, 2))?.playbookVersionTag).toBe('changed')
  })

  test('incompatible workflow edits leave an active stage on its previous snapshot', async () => {
    const fixture = setup(manuscript)
    let current = resolveScriptPlaybook('zh-Hans')
    const playbooks = {
      resolveForCreate: async () => 'method-a',
      resolve: async () => ({ ...current, playbookId: 'method-a' }),
    }
    const scripts = new ScriptsService(fixture.repository, fixture.runtime, playbooks)
    const stages = new ScriptStagesService(fixture.repository, fixture.runtime, fixture.documents, scripts, fixture.runner, playbooks)
    const script = await scripts.create('account-a', undefined, { initialInput: '快递员发现一座排练之城。', locale: 'zh-Hans', title: 'Compatible workflow' })
    const original = await stages.start('account-a', script.id, 1)
    current = { ...withStage1(steps => steps.map((step, index) => index === 0 ? { ...step, id: 'replacement-step', instruction: '不要切入不兼容步骤' } : step)), fingerprint: 'incompatible' }

    await stages.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1 })

    expect((await fixture.runtime.findStageRun('account-a', script.id, 1))?.playbookVersionTag).toBe(original.playbookVersionTag)
    const system = fixture.gateway.inputs.find(input => 'stableSystem' in input && input.trace.purpose === 'creative')
    expect(system && 'stableSystem' in system ? system.stableSystem : '').not.toContain('不要切入不兼容步骤')
  })
})
