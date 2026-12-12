import { expect,test } from 'bun:test'
import { ScriptLiveTextSchema } from '@mina/contracts/modules/screenwriting'
import { InMemoryScriptEventBus } from '../screenwriting-event-bus'
import { ScriptLiveTextPublisher } from '../services/script-live-text'

import type {
ScriptModelGateway,
ScriptStreamingModelInput,
ScriptStructuredModelInput,
} from '../capability/model-gateway'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import { normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import { materializeScriptCandidate } from '../candidate-materializer'
import { withScriptModelFailureUsage } from '../capability/model-failure-usage'
import { assertScriptRoundCanGenerate, scriptRoundBudgetExhausted } from '../validation-runtime.repository'
import { ScriptDocumentsService } from '../services/script-documents.service'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { FakeScreenwritingRuntimeRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-runtime.repository'
import {
ScriptStepRunner
} from './step-runner'
import { readScriptUserMessage } from '../capability/context-assembler'

/** Every target is owned by the step that writes it, as the stage service creates it. */
const ownedBy = (stage: number, step: number) => {
  const write = resolveScriptPlaybook('zh-Hans').stages.find(item => item.stage === stage)!.steps.find(item => item.no === step)!.writes[0]!
  return { docType: write.docType, ownerStage: stage, ownerStepId: write.ownerStepId! }
}
const ownedTarget = (document: { id: string; docType: string; content: string; ownerStage?: number | undefined; ownerStepId?: string | undefined }) =>
  ({ content: document.content, docType: document.docType, documentId: document.id, sectionId: 'sec_body', ownerStage: document.ownerStage, ownerStepId: document.ownerStepId })

class QueueGateway implements ScriptModelGateway {
  calls = 0
  readonly inputs: Array<ScriptStructuredModelInput<unknown> | ScriptStreamingModelInput> = []
  constructor(private readonly values: unknown[]) {}

  async extractStructuredData<T>(input: ScriptStructuredModelInput<T>) {
    this.calls += 1
    this.inputs.push(input as ScriptStructuredModelInput<unknown>)
    const value = input.schema.parse(this.values.shift())
    return { usage: { cachedTokens: 10, completionTokens: 20, promptTokens: 30 }, value }
  }

  async generateCreativeText(input: ScriptStreamingModelInput) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
    await input.beforeCall?.()
    this.calls++
    this.inputs.push(input)
    const response = this.values.shift() as { patches: Array<{ replacement: string }> }
    const value = response.patches[0]!.replacement
    await input.onDelta?.(value)
    return { value, usage: { cachedTokens: 10, completionTokens: 20, promptTokens: 30 } }
  }
}

test('five episodes finish above the former cumulative token cap, with legacy caps ignored and usage retained', async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString(), accountId = 'account-large-batch'
  const script = await repository.createScript({ accountId, id: 'large-batch', locale: 'zh-Hans', timestamp, title: 'Large batch' })
  const episodes = Array.from({ length: 5 }, (_, i) => ({ id: `episode-${i + 1}`, scriptId: script.id, number: i + 1, title: `Episode ${i + 1}` }))
  await repository.createEpisodes({ accountId, episodes, timestamp })
  const targets = await Promise.all(episodes.map(async episode => {
    const document = await repository.createDocument({ accountId, scriptId: script.id, episodeId: episode.id,
      id: `doc-${episode.number}`, content: '## 细纲 [sec_body]\n原稿', ...ownedBy(3, 6),
      title: episode.title, versionId: `version-${episode.number}`, timestamp })
    return { ...ownedTarget(document), episodeId: episode.id, episodeNumber: episode.number }
  }))
  const session = await runtime.ensureSession({ accountId, id: 'session-large-batch', scriptId: script.id, stage: 3, timestamp })
  await runtime.createStageRun({ accountId, id: 'stage-large-batch', scriptId: script.id, sessionId: session.id, stage: 3,
    status: 'running', cursorFrom: 1, cursorTo: 5, timestamp })
  const stageRun = (await runtime.updateStageRun({ accountId, scriptId: script.id, stage: 3, step: 6, timestamp }))!
  const calls: number[] = []
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText(input) {
      await input.beforeCall?.()
      if (input.trace.callId?.startsWith('reply_')) return { value: '五集均已完成。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
      const episode = readScriptUserMessage(input.user).outputs[0].episodeNumber as number
      calls.push(episode)
      await input.onDelta?.(`第 ${episode} 集`)
      await input.onDelta?.('完整细纲')
      return { value: `第 ${episode} 集完整细纲`, usage: { promptTokens: 85_000, completionTokens: 5_000, cachedTokens: 0 } }
    },
  }
  // What the author reads along while each episode is written.
  const bus = new InMemoryScriptEventBus(), reading = new Map<string, { text: string; done: boolean }>()
  bus.subscribe(script.id, event => {
    const packet = ScriptLiveTextSchema.parse(event.payload)
    const shown = reading.get(packet.documentId)?.text ?? ''
    reading.set(packet.documentId, { text: packet.offset === 0 ? packet.text : shown + packet.text, done: packet.done === true })
  })
  const result = await new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway, undefined, undefined, undefined,
    new ScriptLiveTextPublisher(bus)).run({
    accountId, script, stageRun, playbook: resolveScriptPlaybook('zh-Hans'), targets, upstream: 'Synthetic outline',
  })
  expect(calls).toEqual([1, 2, 3, 4, 5])
  expect([...reading].sort()).toEqual(episodes.map(episode => [`doc-${episode.number}`, { text: `第 ${episode.number} 集完整细纲`, done: true }]))
  expect(result.generation.patches).toHaveLength(5)
  expect([...repository.proposals.values()]).toHaveLength(5)
  const round = [...runtime.validation.rounds.values()][0]!
  expect(round.tokensUsed).toBe(450_000)
  expect(round.settings.maxGenerationTokens).toBeUndefined()
  expect(round.targetTasks.every(task => task.status === 'complete')).toBe(true)
  const legacy = { ...round, status: 'active' as const, attemptsUsed: 0,
    settings: { ...round.settings, maxGenerationTokens: 300_000 } }
  expect(scriptRoundBudgetExhausted(legacy, timestamp)).toBe(false)
  expect(() => assertScriptRoundCanGenerate(legacy, stageRun, timestamp)).not.toThrow()
  expect(scriptRoundBudgetExhausted({ ...legacy, attemptsUsed: legacy.settings.maxAttempts }, timestamp)).toBe(true)
  expect(scriptRoundBudgetExhausted(legacy, legacy.deadline)).toBe(true)
  console.log('SCRIPT_LARGE_BATCH', JSON.stringify({ episodes: calls.length, syntheticTokens: round.tokensUsed,
    formerCap: 300_000, completed: round.targetTasks.length, realAiCalls: 0 }))
})

test.each([{ count: 3, capacity: 3 }, { count: 5, capacity: 5 }, { count: 7, capacity: 2 }])(
  '$count isolated episodes follow capacity $capacity and land in episode order', async ({ count, capacity }) => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString(), accountId = 'account-parallel-batch'
  const script = await repository.createScript({ accountId, id: 'parallel-batch', locale: 'zh-Hans', timestamp, title: 'Parallel batch' })
  const episodes = Array.from({ length: count }, (_, i) => ({ id: `parallel-episode-${i + 1}`, scriptId: script.id, number: i + 1, title: `Episode ${i + 1}` }))
  await repository.createEpisodes({ accountId, episodes, timestamp })
  const targets = await Promise.all(episodes.map(async episode => {
    const document = await repository.createDocument({ accountId, scriptId: script.id, episodeId: episode.id,
      id: `parallel-doc-${episode.number}`, docType: 'episode_beatsheet', content: '## 细纲 [sec_body]\n原稿',
      title: episode.title, versionId: `parallel-version-${episode.number}`, timestamp })
    return { content: document.content, documentId: document.id, docType: document.docType, sectionId: 'sec_body',
      episodeId: episode.id, episodeNumber: episode.number }
  }))
  const session = await runtime.ensureSession({ accountId, id: 'session-parallel-batch', scriptId: script.id, stage: 3, timestamp })
  await runtime.createStageRun({ accountId, id: 'stage-parallel-batch', scriptId: script.id, sessionId: session.id, stage: 3,
    status: 'running', cursorFrom: 1, cursorTo: count, timestamp })
  const stageRun = (await runtime.updateStageRun({ accountId, scriptId: script.id, stage: 3, step: 6, timestamp }))!
  const playbook = resolveScriptPlaybook('zh-Hans')
  const stage = Object.assign(playbook.stages[2]!, normalizeScriptStage(playbook.stages[2]!))
  // Episodes that do not read their predecessors are independent texts, written side by side.
  stage.episodic = { ...stage.episodic!, continuity: 0 }
  const write = stage.steps.at(-1)!.writes[0]!
  for (const target of targets) Object.assign(target, { docType: write.docType, ownerStage: 3, ownerStepId: write.ownerStepId })
  // The first episode goes alone until its output begins, so the rest find the shared prompt cached;
  // then the first wave runs together, and later episodes wait outside the provider queue.
  let started = 0, active = 0, peak = 0, release!: () => void, leaderWriting = false
  const allStarted = new Promise<void>(resolve => { release = resolve })
  const gateway: ScriptModelGateway = {
    async batchConcurrency() { return () => capacity },
    async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '三集已完成。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
      expect(input.batch).toBe(true)
      const episode = readScriptUserMessage(input.user).outputs[0].episodeNumber as number
      if (episode === 1) { leaderWriting = true; await input.onDelta?.('第') } else expect(leaderWriting).toBe(true)
      active++; peak = Math.max(peak, active)
      if (++started === Math.min(count, capacity)) release()
      await Promise.race([allStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('episodes were written one at a time')), 1000))])
      // The first episode finishes last; the patches still follow episode order.
      await new Promise(resolve => setTimeout(resolve, (targets.length - episode) * 5))
      active--
      return { value: `第 ${episode} 集完整细纲`, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
    },
  }
  const result = await new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway).run({
    accountId, script, stageRun, playbook, targets, upstream: 'Synthetic outline',
  })
  expect(result.generation.patches.map(patch => patch.episodeNumber)).toEqual(Array.from({ length: count }, (_, index) => index + 1))
  expect(peak).toBe(Math.min(count, capacity))
  expect([...runtime.validation.rounds.values()][0]!.tokensUsed).toBe(20 * count)
})

test('a multi-episode response cannot be published into one episode and does not trigger an automatic paid retry', async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString(), accountId = 'episode-boundary-account'
  const script = await repository.createScript({ accountId, id: 'episode-boundary', locale: 'zh-Hans', timestamp, title: 'Boundary' })
  await repository.createEpisodes({ accountId, episodes: [{ id: 'ep1', scriptId: script.id, number: 1, title: 'Episode 1' }], timestamp })
  const document = await repository.createDocument({ accountId, scriptId: script.id, episodeId: 'ep1', id: 'boundary-doc',
    content: 'Original adopted manuscript', ...ownedBy(3, 6), title: 'Episode 1', versionId: 'boundary-v1', timestamp })
  const session = await runtime.ensureSession({ accountId, id: 'boundary-session', scriptId: script.id, stage: 3, timestamp })
  await runtime.createStageRun({ accountId, id: 'boundary-run', scriptId: script.id, sessionId: session.id, stage: 3,
    status: 'running', cursorFrom: 1, cursorTo: 1, timestamp })
  const stageRun = (await runtime.updateStageRun({ accountId, scriptId: script.id, stage: 3, step: 6, timestamp }))!
  let calls = 0
  const gateway: ScriptModelGateway = { async extractStructuredData() { throw new Error('Unexpected structured call') },
    async generateCreativeText(input) {
      calls++; await input.beforeCall?.()
      return { value: '### 第1集细纲设计\n第一集\n### 第2集细纲设计\n错误串集', usage: { promptTokens: 50, completionTokens: 20, cachedTokens: 0 } }
    } }
  await expect(new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway).run({ accountId, script, stageRun,
    playbook: resolveScriptPlaybook('zh-Hans'), targets: [{ ...ownedTarget(document), episodeId: 'ep1', episodeNumber: 1 }], upstream: 'Mock outline' })).rejects.toThrow('SCRIPT_EPISODE_OUTPUT_MISMATCH')
  expect(calls).toBe(1)
  expect(repository.proposals.size).toBe(0)
  expect(document.content).toBe('Original adopted manuscript')
  const round = [...runtime.validation.rounds.values()][0]!
  expect(round.targetTasks[0]?.status).toBe('failed')
  expect(round.targetTasks[0]?.content).toContain('错误串集')
})

class BlockingGateway implements ScriptModelGateway {
  calls = 0
  private releaseCall!: () => void
  readonly started: Promise<void>
  private readonly unblock: Promise<void>

  constructor(private readonly value: unknown, private readonly routeValue?: unknown) {
    let markStarted!: () => void
    this.started = new Promise((resolve) => { markStarted = resolve })
    this.unblock = new Promise((resolve) => { this.releaseCall = resolve })
    this.markStarted = markStarted
  }

  private readonly markStarted: () => void

  release() { this.releaseCall() }

  async extractStructuredData<T>(input: ScriptStructuredModelInput<T>) {
    this.calls += 1
    this.markStarted()
    await this.unblock
    return {
      usage: { cachedTokens: 0, completionTokens: 1, promptTokens: 1 },
      value: input.schema.parse(input.trace.purpose === 'router' ? this.routeValue : this.value),
    }
  }

  async generateCreativeText(input: ScriptStreamingModelInput) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
    await input.beforeCall?.()
    this.calls++
    this.markStarted()
    await this.unblock
    const value = (this.value as { patches: Array<{ replacement: string }> }).patches[0]!.replacement
    await input.onDelta?.(value)
    return { value, usage: { cachedTokens: 0, completionTokens: 1, promptTokens: 1 } }
  }
}

const sequences = (crisisR: number, crisisE: number) => Array.from({ length: 10 }, (_, index) => {
  const no = index + 1
  return `#seq ${no} [sq_s${String(no).padStart(3, '0')}]\nname: function_${no}\nR: ${no === 7 ? crisisR : no}\nE: ${no === 7 ? crisisE : 100 - no}\n---\n${'剧情'.repeat(20)}`
}).join('\n')

for (const route of [false, true]) test(`StepRunner grants one caller ownership before ${route ? 'routing' : 'generation'}`, async () => {
  const repository = new FakeScreenwritingRepository()
  const runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({
    accountId: 'account-a', id: 'script-claim', locale: 'zh-Hans', timestamp, title: 'Claim',
  })
  const content = '## Audience [sec_body]'
  const document = await repository.createDocument({
    accountId: 'account-a', content, ...ownedBy(1, 1), id: 'doc-claim',
    scriptId: script.id, timestamp, title: 'Synopsis', versionId: 'claim-v1',
  })
  const session = await runtime.ensureSession({
    accountId: 'account-a', id: 'session-claim', scriptId: script.id, stage: 1, timestamp,
  })
  const stageRun = await runtime.createStageRun({
    accountId: 'account-a', id: 'stage-run-claim', scriptId: script.id,
    sessionId: session.id, stage: 1, status: 'running', timestamp,
  })
  const gateway = new BlockingGateway({
    patches: [{
      docType: 'synopsis_package', episodeNumber: null,
      replacement: 'audience: 掌控者型\nchannel: 求必得\ndrive: 事件驱动\narchetype: 金羊毛型\narchetype_parts: 路径 / 团队 / 成长\nlogline: X',
      sectionId: 'sec_body',
    }],
    report: { sections: [], title: 'Claim' },
  }, { decisions: [{ key: 'M02', activate: true, reason: 'test' }] })
  const runner = new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway)
  const playbook = resolveScriptPlaybook('zh-Hans')
  if (route) playbook.stages[0]!.steps[0]!.mayActivate = ['M02']
  const input = {
    accountId: 'account-a',
    playbook,
    ...(route ? { userNotes: 'Add the optional module.' } : {}),
    script,
    stageRun,
    targets: [ownedTarget(document)],
    upstream: 'idea',
  }

  const first = runner.run(input)
  await gateway.started
  await expect(runner.run(input)).rejects.toThrow('SCRIPT_STEP_ALREADY_RUNNING')
  expect(gateway.calls).toBe(1)
  gateway.release()
  await first
  // The author reply follows the delivered drafts on its own.
  await runner.drainReplies()
  expect(gateway.calls).toBe(route ? 2 : 1)
  expect([...runtime.stepRuns.values()]).toHaveLength(1)
  const round = [...runtime.validation.rounds.values()][0]!
  expect(round.attemptsUsed).toBe(1)
  expect(round.tokensUsed).toBe(2)
  expect(round.callUsage).toHaveLength(route ? 3 : 2)
  expect(round.routing).toMatchObject({ moduleKeys: route ? ['M02'] : [], promptTokens: route ? 1 : 0,
    stepRunId: [...runtime.stepRuns.keys()][0] })
  if (route) expect([...runtime.stepRuns.values()][0]!.moduleKeys).toContain('M02')
})

for (const restart of [false, true]) test(`StepRunner reports a method check without rewriting${restart ? ' across a restart' : ''} and preserves every candidate`, async () => {
  const repository = new FakeScreenwritingRepository()
  const runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'account-a', id: 'script-a', locale: 'zh-Hans', timestamp, title: 'A' })
  const document = await repository.createDocument({
    accountId: 'account-a', content: `## Sequences [sec_body]\n${sequences(60, 70)}`,
    ...ownedBy(2, 3), id: 'doc-a', scriptId: script.id, timestamp, title: 'Outline', versionId: 'v1',
  })
  const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-a', scriptId: script.id, stage: 2, timestamp })
  let stageRun = await runtime.createStageRun({
    accountId: 'account-a', id: 'stage-run-a', playbookVersionTag: 'v1', scriptId: script.id,
    sessionId: session.id, stage: 2, status: 'running', timestamp,
  })
  stageRun = (await runtime.updateStageRun({
    accountId: 'account-a', scriptId: script.id, stage: 2, step: 3, timestamp,
  }))!
  const response = (replacement: string) => ({
    patches: [{ docType: 'outline_package', episodeNumber: null, replacement, sectionId: 'sec_body' }],
    report: { sections: [], title: 'Audit' },
  })
  const gateway = new QueueGateway([{ decisions: [{ key: 'M13', activate: true, reason: 'test' }] }, response(sequences(40, 50)), response(sequences(0, 0))])
  const playbook = resolveScriptPlaybook('zh-Hans')
  playbook.stages.find((stage) => stage.stage === 2)!.steps.find((step) => step.no === 3)!.mayActivate = ['M13']
  const input = {
    accountId: 'account-a',
    playbook,
    script,
    stageRun,
    targets: [ownedTarget(document)],
    upstream: document.content, userNotes: 'Use the extra module.',
  }
  const documents = new ScriptDocumentsService(repository)
  if (restart) {
    const interrupted = new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, {
      async materialize(input) {
        await materializeScriptCandidate(input, { runtime, documents })
        throw new Error('worker stopped between attempts')
      },
    })
    await expect(interrupted.run(input)).rejects.toThrow('worker stopped between attempts')
    input.stageRun = (await runtime.findStageRun('account-a', script.id, 2))!
    expect(input.stageRun.status).toBe('awaiting_checkpoint')
  }
  const runner = new ScriptStepRunner(runtime, documents, gateway)
  const result = await runner.run(input)
  await runner.drainReplies()
  expect(gateway.calls).toBe(2)
  expect(gateway.inputs.map((item) => item.trace.purpose)).toEqual(['router', 'creative'])
  expect(gateway.inputs[0]?.trace.stepRunId).toBe(gateway.inputs[1]?.trace.stepRunId)
  expect([...runtime.validation.rounds.values()][0]?.routing).toMatchObject({ moduleKeys: ['M13'], promptTokens: 30, completionTokens: 20 })
  expect([...runtime.stepRuns.values()].map((run) => [run.attempt, run.status])).toEqual([[0, 'succeeded']])
  expect([...runtime.stepRuns.values()][0]?.violations).toEqual([])
  expect(result.stageRun).toMatchObject({ attempt: 0, status: 'awaiting_checkpoint', step: 3 })
  expect(runtime.validation.runs.size).toBe(1)
  expect([...runtime.validation.rounds.values()][0]?.attemptsUsed).toBe(1)
  expect([...runtime.validation.rounds.values()][0]?.tokensUsed).toBe(50)
  // A worker that stopped before delivery never wrote the reply; recovery delivers the drafts without one.
  expect([...runtime.validation.rounds.values()][0]?.callUsage.map((call) => `${call.purpose}:${call.tokens}`))
    .toEqual(['router:50', 'creative:50', ...(restart ? [] : ['author_reply:0'])])
  expect(repository.proposals.size).toBe(1)
  expect(runtime.outputs).toHaveLength(1)
  expect(runtime.messages.filter((message) => message.body.type === 'violations')).toHaveLength(0)
  expect(runtime.events.filter((event) => event.type.startsWith('step.'))
    .every((event) => typeof event.payload.stepRunId === 'string')).toBe(true)
  expect(runtime.messages.find((message) => message.body.type === 'proposal')?.body).toMatchObject({
    artifacts: [{
      documentId: document.id,
      docType: 'step_result',
      sectionIds: ['sec_body'],
    }],
    type: 'proposal',
  })
})

for (const failureAt of ['model', 'empty', 'proposal'] as const) test(`StepRunner preserves actual usage when ${failureAt} fails and replay makes no paid call`, async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'account-a', id: `script-usage-${failureAt}`, locale: 'zh-Hans', timestamp, title: 'Usage' })
  const content = '## Audience [sec_body]'
  const document = await repository.createDocument({ accountId: 'account-a', id: `doc-usage-${failureAt}`, scriptId: script.id,
    ...ownedBy(1, 1), content, title: 'Synopsis', versionId: `version-usage-${failureAt}`, timestamp })
  const session = await runtime.ensureSession({ accountId: 'account-a', id: `session-usage-${failureAt}`, scriptId: script.id, stage: 1, timestamp })
  const stageRun = await runtime.createStageRun({ accountId: 'account-a', id: `stage-usage-${failureAt}`, scriptId: script.id,
    sessionId: session.id, stage: 1, status: 'running', timestamp })
  const usage = { promptTokens: 30, completionTokens: 20, cachedTokens: 10 }
  const gateway = new QueueGateway([])
  gateway.generateCreativeText = async (input) => {
    if (input.trace.callId?.startsWith('reply_')) return { value: '本次创作回复', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
    gateway.calls++
    if (failureAt === 'model') throw withScriptModelFailureUsage(new Error('provider failed'), usage)
    return { usage, value: failureAt === 'empty' ? '  ' : '完整自由稿' }
  }
  if (failureAt === 'proposal') repository.createDocumentProposal = async () => { throw new Error('proposal store unavailable') }
  const input = { accountId: 'account-a', script, stageRun, playbook: resolveScriptPlaybook('zh-Hans'), upstream: 'idea',
    targets: [ownedTarget(document)] }
  const runner = new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway)
  await expect(runner.run(input)).rejects.toThrow()
  const round = [...runtime.validation.rounds.values()][0]!, owner = [...runtime.stepRuns.values()][0]!
  expect(round).toMatchObject({ tokensUsed: 50, status: 'paused', attemptsUsed: 1 })
  expect(round.callUsage[0]).toMatchObject({ stepRunId: owner.id, purpose: 'creative', tokens: 50 })
  // No reply is written for drafts that were never delivered.
  expect(round.callUsage).toHaveLength(1)
  expect(owner.status).toBe('failed')
  expect(owner).toMatchObject(usage)
  await runner.run({ ...input, requestId: `replay-${failureAt}` }).catch(() => undefined)
  expect(gateway.calls).toBe(1)
  expect([...runtime.validation.rounds.values()]).toHaveLength(1)
  expect([...runtime.validation.rounds.values()][0]?.tokensUsed).toBe(50)
})

test('a failed module router leaves the step on its own modules and still accounts the router call', async () => {
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'account-a', id: 'script-router-fallback', locale: 'zh-Hans', timestamp, title: 'Router' })
  const content = '## Audience [sec_body]'
  const document = await repository.createDocument({ accountId: 'account-a', id: 'doc-router-fallback', scriptId: script.id,
    ...ownedBy(1, 1), content, title: 'Synopsis', versionId: 'version-router-fallback', timestamp })
  const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-router-fallback', scriptId: script.id, stage: 1, timestamp })
  const stageRun = await runtime.createStageRun({ accountId: 'account-a', id: 'stage-router-fallback', scriptId: script.id,
    sessionId: session.id, stage: 1, status: 'running', timestamp })
  const usage = { promptTokens: 30, completionTokens: 20, cachedTokens: 10 }
  const gateway = new QueueGateway([])
  const routerDeadlines: Array<number | undefined> = []
  gateway.extractStructuredData = async (input) => {
    routerDeadlines.push(input.deadlineAt)
    throw withScriptModelFailureUsage(new Error('AI_PROVIDER_TIMEOUT'), usage)
  }
  gateway.generateCreativeText = async (input) => ({ value: input.trace.callId?.startsWith('reply_') ? '回复' : '完整自由稿', usage })
  const playbook = resolveScriptPlaybook('zh-Hans')
  playbook.stages[0]!.steps[0]!.mayActivate = ['M02']
  const runner = new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway)
  const result = await runner.run({ accountId: 'account-a', script, stageRun, playbook, upstream: 'idea', userNotes: 'Add the optional module.',
    targets: [ownedTarget(document)] })
  await runner.drainReplies()
  expect(result.generation.patches).toHaveLength(1)
  expect(routerDeadlines[0]).toBeGreaterThan(Date.now())
  const owner = [...runtime.stepRuns.values()][0]!
  expect(owner.status).not.toBe('failed')
  expect([...runtime.validation.rounds.values()][0]!.callUsage.map(call => call.purpose)).toContain('router')
})

for (const outcome of ['success', 'provider', 'configuration', 'usage', 'persist', 'provider_and_usage'] as const) test(`separate chat reply preserves draft and survives replay: outcome=${outcome}`, async () => {
  const replyFails = outcome !== 'success'
  const repository = new FakeScreenwritingRepository(), runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'account', id: 'script-reply', locale: 'zh-Hans', timestamp, title: 'Reply' })
  const document = await repository.createDocument({ accountId: 'account', id: 'doc-reply', scriptId: script.id,
    ...ownedBy(1, 1), content: '原来的故事', title: '梗概', versionId: 'v1', timestamp })
  const session = await runtime.ensureSession({ accountId: 'account', id: 'session-reply', scriptId: script.id, stage: 1, timestamp })
  const stageRun = await runtime.createStageRun({ accountId: 'account', id: 'stage-reply', scriptId: script.id, sessionId: session.id, stage: 1, status: 'running', timestamp })
  const inputs: ScriptStreamingModelInput[] = []
  const recordUsage = runtime.validation.recordUsage.bind(runtime.validation)
  runtime.validation.recordUsage = async input => {
    if (input.purpose === 'author_reply' && (outcome === 'usage' || outcome === 'provider_and_usage')) throw new Error('PRIVATE ledger detail')
    return recordUsage(input)
  }
  const appendMessage = runtime.appendMessage.bind(runtime)
  runtime.appendMessage = async input => {
    if (outcome === 'persist' && input.body.type === 'step_report' && input.body.sections.some(section => section.id === 'assistant_reply')) throw new Error('PRIVATE database detail')
    return appendMessage(input)
  }
  const draft = '她发现真相，却决定留下。', reply = '保留了结尾，把她选择留下的原因放到了发现真相之后。'
  const gateway: ScriptModelGateway = {
    async extractStructuredData() { throw new Error('JSON should not be used') },
    async generateCreativeText(input) {
      inputs.push(input); await input.beforeCall?.()
      const isReply = input.trace.callId?.startsWith('reply_')
      const usage = { promptTokens: isReply ? 12 : 30, completionTokens: isReply ? 8 : 20, cachedTokens: 0 }
      if (isReply && (outcome === 'provider' || outcome === 'provider_and_usage')) throw withScriptModelFailureUsage(new Error('provider timeout PRIVATE upstream detail'), usage)
      if (isReply && outcome === 'configuration') throw withScriptModelFailureUsage(new Error('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED'), usage)
      return { value: isReply ? reply : draft, usage }
    },
  }
  const documents = new ScriptDocumentsService(repository)
  const input = { accountId: 'account', script, stageRun, playbook: resolveScriptPlaybook('zh-Hans'), userNotes: '保留结尾', upstream: '作者的故事素材',
    targets: [ownedTarget(document)] }
  const runner = new ScriptStepRunner(runtime, documents, gateway)
  const result = await runner.run(input)
  // The drafts are delivered before the reply is written.
  expect(result.stageRun.status).toBe('awaiting_checkpoint')
  expect([...repository.proposals.values()][0]?.proposedContent).toBe(draft)
  expect(inputs).toHaveLength(1)
  await runner.drainReplies()
  expect(inputs).toHaveLength(2)
  expect(inputs[1]!.trace.purpose).toBe('author_reply')
  expect(JSON.parse(inputs[1]!.user).authorRequest).toBe('保留结尾')
  expect(JSON.parse(inputs[1]!.user).drafts[0].after).toBe(draft)
  const usageFailed = outcome === 'usage' || outcome === 'provider_and_usage'
  expect([...runtime.validation.rounds.values()][0]).toMatchObject({ tokensUsed: usageFailed ? 50 : 70 })
  expect([...runtime.validation.rounds.values()][0]!.callUsage.map(call => [call.purpose, call.tokens])).toEqual([['creative', 50], ...(usageFailed ? [] : [['author_reply' as const, 20]])])
  const reports = runtime.messages.filter(message => message.body.type === 'step_report')
  const proposalIndex = runtime.messages.findIndex(message => message.body.type === 'proposal')
  expect(runtime.messages.indexOf(reports[0]!)).toBeLessThan(proposalIndex)
  // The reply joins the same turn as its own message; a failed reply leaves the drafts as they are.
  expect(reports.flatMap(message => message.body.type === 'step_report' ? message.body.sections.map(section => section.content) : [])).toEqual(replyFails ? [] : [reply])
  expect(reports.every(message => message.stepRunId === reports[0]!.stepRunId)).toBe(true)
  expect(runtime.events.some(event => event.payload.phase === (replyFails ? 'reply_failed' : 'reply_completed'))).toBe(true)
  if (replyFails) {
    const failureEvent = runtime.events.find(event => event.payload.phase === 'reply_failed')!
    expect(failureEvent.payload.failure).toMatchObject({
      callId: `reply_${inputs[1]!.trace.stepRunId}`,
      failurePhase: outcome === 'persist' ? 'persist' : outcome === 'usage' ? 'usage' : outcome === 'configuration' ? 'prepare' : 'generation',
      errorCode: outcome === 'configuration' ? 'SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED'
        : outcome === 'provider' || outcome === 'provider_and_usage' ? 'AI_PROVIDER_TIMEOUT' : 'SCRIPT_AUXILIARY_FAILED',
    })
    if (outcome === 'provider_and_usage') expect(failureEvent.payload.secondaryFailures).toMatchObject([{ failurePhase: 'usage' }])
    expect(JSON.stringify(failureEvent)).not.toContain('PRIVATE')
  }
  const replay = new ScriptStepRunner(runtime, documents, gateway)
  await replay.run({ ...input, stageRun: result.stageRun })
  await replay.drainReplies()
  expect(inputs).toHaveLength(2)
  expect(runtime.messages.filter(message => message.body.type === 'step_report')).toHaveLength(reports.length)
})

const routedFixture = async (options: { routerFails?: boolean; tier?: 'fast' | 'judge' } = {}) => {
  const repository = new FakeScreenwritingRepository()
  const runtime = new FakeScreenwritingRuntimeRepository()
  const timestamp = new Date().toISOString()
  const script = await repository.createScript({ accountId: 'account-a', id: 'script-route', locale: 'zh-Hans', timestamp, title: 'Route' })
  const document = await repository.createDocument({ accountId: 'account-a', content: '', ...ownedBy(1, 1), id: 'doc-route',
    scriptId: script.id, timestamp, title: 'Step', versionId: 'route-v1' })
  const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-route', scriptId: script.id, stage: 1, timestamp })
  const playbook = resolveScriptPlaybook('zh-Hans')
  playbook.modules = playbook.modules.map(module => module.key === 'M10' ? { ...module, name: '换皮言情', activateWhen: ['作者选择换皮方向'] } : module)
  const step = playbook.stages[0]!.steps[0]!
  step.mayActivate = ['M10']
  if (options.tier) step.modelTier = options.tier
  const draft = { patches: [{ docType: 'step_result', episodeNumber: null, replacement: '诊断正文', sectionId: 'sec_body' }], report: { sections: [], title: 'Route' } }
  const verdict = { decisions: [{ key: 'M10', activate: true, reason: '作者选择了换皮' }] }
  const gateway = new QueueGateway(options.routerFails ? [{ wrong: true }, draft, verdict, draft] : [verdict, draft, draft])
  const runner = new ScriptStepRunner(runtime, new ScriptDocumentsService(repository), gateway)
  const run = async (id: string) => {
    const stageRun = await runtime.createStageRun({ accountId: 'account-a', id, scriptId: script.id, sessionId: session.id, stage: 1, status: 'running', timestamp })
    await runner.run({ accountId: 'account-a', playbook, script, stageRun, targets: [ownedTarget(document)], upstream: '作者想改编一部言情小说' })
    await runner.drainReplies()
    return stageRun
  }
  return { gateway, runtime, run }
}

test('on-demand modules are routed from the step material even without an author request, and load by name at the end of the step text', async () => {
  const { gateway, runtime, run } = await routedFixture()
  await run('stage-route-a')
  const [router, creative] = gateway.inputs
  expect(router?.trace.purpose).toBe('router')
  const routerUser = JSON.parse((router as ScriptStructuredModelInput<unknown>).user)
  expect(routerUser.candidates).toEqual([{ key: 'M10', name: '换皮言情', conditions: ['作者选择换皮方向'] }])
  expect(routerUser.material.shared[0]).toMatchObject({ title: '初始素材', text: '作者想改编一部言情小说' })
  const stepText = readScriptUserMessage((creative as ScriptStreamingModelInput).user).stepText ?? ''
  expect(stepText.indexOf('# Methods loaded for this run')).toBeGreaterThan(stepText.indexOf('# Current step'))
  expect(stepText).toContain('## 换皮言情')
  expect((creative as ScriptStreamingModelInput).stableSystem).not.toContain('## 换皮言情')
  // One script stage shares one cache key, whatever its step or episode.
  expect((creative as ScriptStreamingModelInput).promptCacheKey).toMatch(/^mina-script-[0-9a-f]{32}$/)
  const stepRun = [...runtime.stepRuns.values()][0]!
  expect(stepRun.routing).toMatchObject({ status: 'completed', decisions: [{ key: 'M10', name: '换皮言情', activate: true, reason: '作者选择了换皮' }] })
  expect(stepRun.moduleNames?.M10).toBe('换皮言情')
  expect(runtime.events.filter(event => event.payload.phase === 'routing_completed')).toHaveLength(1)
})

test('a router that cannot answer leaves the step on its fixed modules and says so', async () => {
  const { gateway, runtime, run } = await routedFixture({ routerFails: true })
  await run('stage-route-failed')
  const creative = gateway.inputs.find(input => input.trace.purpose === 'creative') as ScriptStreamingModelInput
  expect(creative.user).not.toContain('# Methods loaded for this run')
  expect([...runtime.stepRuns.values()][0]!.routing).toMatchObject({ status: 'failed', decisions: [{ key: 'M10', activate: false }] })
  expect(runtime.events.filter(event => event.payload.phase === 'routing_failed')).toHaveLength(1)
})

test('identical material reuses the earlier verdict instead of calling the router again', async () => {
  const { gateway, runtime, run } = await routedFixture()
  const stageRun = await run('stage-route-reuse')
  await runtime.updateStageRun({ accountId: 'account-a', scriptId: stageRun.scriptId, stage: 1, status: 'running', pendingStepRunId: null, timestamp: new Date().toISOString() })
  const before = gateway.inputs.filter(input => input.trace.purpose === 'router').length
  expect(before).toBe(1)
  expect(await runtime.findStepRouting({ accountId: 'account-a', stageRunId: stageRun.id, step: 1,
    fingerprint: [...runtime.stepRuns.values()][0]!.routing!.fingerprint! })).toMatchObject({ status: 'completed' })
})

test('a step writes with its own model tier, whatever its modules', async () => {
  const { gateway, run } = await routedFixture({ tier: 'fast' })
  await run('stage-route-tier')
  expect((gateway.inputs.find(input => input.trace.purpose === 'creative') as ScriptStreamingModelInput).tier).toBe('fast')
  expect(gateway.inputs.find(input => input.trace.purpose === 'router')?.tier).toBe('fast')
})
