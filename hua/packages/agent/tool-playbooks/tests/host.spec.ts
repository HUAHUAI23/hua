/** @hua/tool-playbooks 与真实 @hua/playbooks + @hua/chains + @hua/policy Host 插件的端到端集成测试。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import * as chains from '@hua/chains'
import type { ModelKey } from '@hua/contracts'
import * as db from '@hua/db'
import * as documents from '@hua/documents'
import { newProjectId, uuidv7 } from '@hua/ids'
import * as playbooks from '@hua/playbooks'
import * as policy from '@hua/policy'
import * as promptPacks from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import * as documentTools from '@hua/tool-documents'
import * as usage from '@hua/usage'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as tools from '../src/index.ts'
import { method } from './fixture.ts'

const ROUTE = { provider: 'hua-mock', model: 'mock-model' } as const

async function createRealToolHost(sessionBudgetCny: number | 'unlimited' = 0.45) {
  const home = await mkdtemp(join(tmpdir(), 'hua-tool-playbooks-host-'))
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })

  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, home)
  await ctx.plugin(TokenMeter)
  await ctx.plugin(Approval)
  await ctx.plugin(db)
  await ctx.plugin(kit)
  await ctx.plugin(usage)
  await ctx.plugin(policy, {
    autonomy: 'ask_every_time',
    singleCallThreshold: 1,
    sessionBudget: sessionBudgetCny === 'unlimited' ? 'unlimited' : { USD: 5, CNY: sessionBudgetCny },
  })
  await ctx.plugin(canvas)
  ctx.provide('connections', { sourceFor: () => 'byok' })
  ctx.provide('storyAssets', createFakeStoryAssets())
  ctx.provide('styleProfiles', createFakeStyleProfiles())
  ctx.provide('generation', {
    spec: (key: ModelKey) => ({
      key,
      kind: 'video' as const,
      displayName: '视频',
      apiFormats: [],
      capabilities: { outputKind: 'video' as const },
      pricing: { currency: 'CNY' },
    }),
  })
  const jobs: { id: string; kind: string; done: Promise<{ status: string; detail?: string }> }[] = []
  const wait = vi.fn(async (id: string) => jobs.find(job => job.id === id)!.done)
  const startJob = vi.fn<Context['jobs']['start']>(spec => {
    const id = brandString<ReturnType<Context['jobs']['start']>>(`job-${uuidv7()}`)
    const { done } = spec.run({ id, append() {}, updateProgress() {} })
    jobs.push({ id, kind: spec.kind, done })
    return id
  })
  ctx.provide('jobs', { start: startJob, wait, events: { subscribe: vi.fn() } })

  await mountAgentLoopTestHarness(ctx)
  ctx.on('session/flush', () => {})
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(async function* (request) {
    const extracting = JSON.stringify(request.messages).includes('Extract only named story characters')
    const text = extracting ? 'NONE' : '# 第一场 海上相遇\n\n渔火在雾中亮起。'
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: extracting ? 1 : 50 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })

  await ctx.plugin(documents)
  await ctx.plugin(promptPacks)
  // maxInputTokens=50000, maxTokens=4096, maxRepairs=1 -> 每次调用上限 (0.05*1 + 0.004096*2)*2 ≈ 0.116384 CNY
  await ctx.plugin(chains, {
    routes: sessionBudgetCny === 'unlimited' ? [] : [{
      ...ROUTE,
      price: { currency: 'CNY', input: 1, output: 2, cacheRead: 1, cacheWrite: 1 },
      limits: { maxRepairs: 1, maxInputTokens: 50000, maxTokens: 4096 },
      messageOverheadTokens: 16,
    }],
  })
  await ctx.plugin(playbooks)

  ctx.provide('sessionController', {
    resolveAgent: async () => ({ error: { code: 'session/not-found' } }),
    create: async ({ sessionId }: { sessionId: SessionId }) => {
      await ctx.agents.create({ sessionId, agentOptions: ROUTE, setup: async scoped => { await scoped.plugin(tools) } })
      return { sessionId }
    },
  })
  const openBoundAgent = async (name: string, bind = true) => {
    const { agent } = await ctx.agents.create({
      sessionId: SessionId(name),
      agentOptions: ROUTE,
      setup: async scoped => {
        await scoped.plugin(tools)
        await scoped.plugin(documentTools)
      },
    })
    const createdCanvas = ctx.canvas.create({ title: name })
    if (bind) ctx.canvas.bindSession(createdCanvas.id, agent.session.id)
    const scope = playbooks.WRITING_SCOPE
    let seq = 0
    const invokeTool = (tool: string, args: object, callId = ToolCallId(`${name}-call-${++seq}`)) => executeModelToolFixture(ctx, {
      agent,
      name: tool,
      arguments: args,
      callId,
      signal: new AbortController().signal,
    })
    const invoke = (tool: string, args: object) => invokeTool(tool.endsWith('_task') ? tool : `playbook_${tool}`, args)
    return { agent, canvasId: createdCanvas.id, scope, invoke, invokeTool }
  }

  return { ctx, stream, openBoundAgent, jobs, wait }
}

it.each([true, false])('普通对话用默认方法创建、读取作品和检查未知任务不建图（所属工作区 %s）', async registered => {
  const { ctx, openBoundAgent } = await createRealToolHost('unlimited')
  const chat = await openBoundAgent('no-target', false)
  if (registered) vi.spyOn(ctx.canvas, 'projectForSession').mockReturnValue(newProjectId())
  expect(await chat.invoke('read', { view: 'scripts' })).toMatchObject({ isError: false, value: { items: [] } })
  const created = await chat.invoke('create_from_text', { title: '山林', text: '雾散了。', requestId: 'story' })
  expect(created.isError).toBe(false)
  const [work] = ctx.playbooks.list(chat.scope).items
  expect(work?.title).toBe('山林')
  expect(await chat.invoke('read', { view: 'script', id: work!.id })).toMatchObject({ isError: false })
  const { source } = ctx.playbooks.read(work!.id)
  expect(created.value).toMatchObject({ document: source })
  expect(await chat.invokeTool('doc_read', source)).toMatchObject({ value: { content: '雾散了。' } })
  const { documentId } = source
  expect(await chat.invokeTool('doc_save', { documentId, content: '山路。', expectedVersion: 1 })).toMatchObject({ value: { version: 2 } })
  expect(await chat.invokeTool('list_doc_versions', { documentId })).toMatchObject({ isError: false })
  expect(await chat.invokeTool('check_doc_sources', { documentId })).toMatchObject({ value: { stale: false } })
  expect(await chat.invokeTool('restore_doc_version', { ...source, expectedVersion: 2 })).toMatchObject({ value: { version: 3 } })
  expect(ctx.documents.read(documentId).content).toBe('雾散了。')
  expect(await chat.invokeTool('doc_list', {})).toMatchObject({ value: { documents: [] } })
  expect((await chat.invoke('check_task', { taskId: 'unknown' })).isError).toBe(true)
  expect(ctx.canvasSelection.current(ctx.canvas, chat.agent.session)).toBeUndefined()
})

it('普通对话仅从本工作区的最新非分镜文档复制原文，相同调用不重复建作品', async () => {
  const { ctx, openBoundAgent } = await createRealToolHost('unlimited')
  const { invokeTool, invoke, scope } = await openBoundAgent('local', false)
  const workspace = { kind: 'project', id: newProjectId() } as const
  vi.spyOn(ctx.canvas, 'projectForSession').mockReturnValue(workspace.id)
  const input = { title: '同名', kind: 'script', content: '海边' } as const
  expect(await invokeTool('doc_create', input)).toMatchObject({ isError: false })
  const documentId = ctx.documents.list(workspace)[0]!.id
  const foreign = ctx.documents.create({ ...workspace, id: newProjectId() }, { ...input, author: 'person' })
  const shots = ctx.documents.create(workspace, { ...input, kind: 'storyboard', author: 'person' })
  const args = (id: string, version = 1) => ({ title: input.title, source: { documentId: id, version } })
  expect((await invokeTool('doc_read', { documentId: foreign.id })).error?.info?.code).toBe('HUA_DOC_NOT_FOUND')
  expect((await invoke('create', args(foreign.id))).error?.info?.code).toBe('HUA_PLY_NOT_FOUND')
  expect((await invoke('create', args(shots.id))).error?.info?.code).toBe('HUA_PLY_MISSING_INPUT')
  ctx.documents.save(documentId, '夜海🌙', { expectedVersion: 1, author: 'person' })
  expect((await invoke('create', args(documentId))).error?.info?.code).toBe('HUA_PLY_STALE_INPUT')
  expect(ctx.documents.list(scope)).toHaveLength(0)
  const create = () => invokeTool('playbook_create', args(documentId, 2), ToolCallId('copy'))
  const [first, replay] = await Promise.all([create(), create()])
  expect(first.isError).toBe(false)
  expect(replay.value).toEqual(first.value)
  const works = ctx.playbooks.list(scope).items
  expect(works).toHaveLength(1)
  const { source } = ctx.playbooks.read(works[0]!.id)
  expect(first.value).toMatchObject({ document: source })
  expect(ctx.documents.list(scope)).toMatchObject([{ id: source.documentId, currentVersion: 1 }])
  ctx.documents.save(documentId, '日出', { expectedVersion: 2, author: 'person' })
  expect(await invokeTool('doc_read', source)).toMatchObject({ value: { content: '夜海🌙' } })
  expect(ctx.canvas.list()).toHaveLength(1)
})

it('真实 Host 装配下 Agent 工具完成发布、建剧、紧预算写作、采纳后整理与交接，且换画布可读', async () => {
  // 预算 0.20 CNY：仅够容纳单次上限 (~0.116 CNY)，若 dispatching 与服务内复核重复计费 (>0.232 CNY) 则会被误拒。
  const { ctx, stream, openBoundAgent } = await createRealToolHost(0.2)
  const writer = await openBoundAgent('writer')
  const outsider = await openBoundAgent('outsider')
  const project = newProjectId()
  vi.spyOn(ctx.canvas, 'projectForSession').mockImplementation(id => id === outsider.agent.session.id ? project : undefined)

  const sourceDoc = ctx.documents.create(writer.scope, {
    kind: 'text',
    title: '原文',
    content: '海雾之中，两艘小船相遇。',
    author: 'person',
  })

  const published = await writer.invoke('publish', method)
  expect(published.isError).toBe(false)
  const methodId = ctx.playbooks.listMethods(writer.scope).items[0]!.id

  const created = await writer.invoke('create', {
    methodId,
    title: '雾海',
    source: { documentId: sourceDoc.id, version: 1 },
  })
  expect(created.isError).toBe(false)
  const scriptId = ctx.playbooks.list(writer.scope).items[0]!.id
  const step = {
    scriptId,
    expectedRevision: 2,
    position: {
      stageId: brandString<playbooks.StageId>('drafts'),
      stepId: brandString<playbooks.StepId>('write'),
      episode: 1,
    },
  }

  // 其他普通对话也能读取作品。
  expect(await outsider.invoke('read', { view: 'script', id: scriptId })).toMatchObject({ isError: false })

  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await writer.invoke('episode_count', { scriptId, expectedRevision: 1, count: 2 })).toMatchObject({ value: { episodeCount: 2 } })
  approval.mockClear()
  const started = await writer.invoke('run', { ...step, requestId: 'ep1-run' })
  expect(started).toMatchObject({
    isError: false,
    meta: { status: 'running', scope: writer.scope },
  })
  const runId = ctx.playbooks.read(scriptId).activeRun!.id

  expect(ctx.agents.get(playbooks.writingSessionId(scriptId))).toBeDefined()
  await vi.waitFor(async () => {
    expect(await writer.invoke('check_task', { taskId: runId })).toMatchObject({
      isError: false,
      meta: { status: 'awaiting_checkpoint' },
    })
  })
  expect(stream).toHaveBeenCalledTimes(1)

  const adopted = await writer.invoke('decide', {
    scriptId,
    expectedRevision: 2,
    runId,
    action: 'adopt',
  })
  expect(adopted).toMatchObject({
    isError: false,
    meta: { status: 'adopted', revision: 3 },
  })
  const adoptedCp = ctx.playbooks.read(scriptId, step.position).checkpoints[0]!
  const read = await outsider.invoke('read', { view: 'script', id: scriptId, position: step.position })
  const manuscript = { documentId: adoptedCp.documentId, version: adoptedCp.version }
  expect(read.value).toMatchObject({ document: manuscript })
  expect(await outsider.invokeTool('doc_read', manuscript)).toMatchObject({ value: { content: '# 第一场 海上相遇\n\n渔火在雾中亮起。' } })
  expect(adoptedCp).toMatchObject({
    kind: 'adopt',
    seq: 1,
    version: 1,
  })
  expect(ctx.documents.history(adoptedCp.documentId)[0]).toMatchObject({
    version: 1,
    author: 'agent',
  })

  await vi.waitFor(() => { expect(ctx.playbooks.read(scriptId).characterSync).toBeUndefined() })
  expect(stream).toHaveBeenCalledTimes(2)
  const handoff = await writer.invoke('handoff', { scriptId, episode: 1 })
  expect(handoff).toMatchObject({
    isError: false,
    meta: { status: 'handoff', revision: 4 },
  })
  expect(approval).toHaveBeenCalledOnce()

  const { documentId } = adoptedCp
  const target = (version: number) => ({ scriptId, position: step.position, draft: { documentId, version } })
  const original = '渔火在雾中亮起。'
  const replacement = '灯塔划破夜色。'
  const rewrite = { ...target(1), original, replacement }
  expect(await writer.invoke('rewrite_selection', { ...rewrite, original: '不存在' })).toMatchObject({ isError: true })
  expect(approval).toHaveBeenCalledOnce()
  approval.mockResolvedValueOnce('rejected')
  expect(await writer.invoke('rewrite_selection', rewrite)).toMatchObject({ isError: true })
  expect(approval.mock.calls.at(-1)?.[0].reason).toContain(`− ${original}\n+ ${replacement}`)
  const first = ctx.documents.read(documentId)
  expect(first.version).toBe(1)
  expect(await writer.invoke('rewrite_selection', rewrite)).toMatchObject({ value: { status: 'saved', document: target(2).draft } })
  const second = ctx.documents.read(documentId)
  expect(second).toMatchObject({ author: 'agent', version: 2, content: first.content.replace(original, replacement) })
  const ending = '\n\n他放下了桨。'
  ctx.documents.save(documentId, second.content + ending, { author: 'person', expectedVersion: 2 })
  expect(await writer.invoke('revisions', target(3))).toMatchObject({ value: {
    items: [{ version: 3, author: 'person' }, { version: 2, author: 'agent' }, { version: 1, author: 'agent' }],
  } })
  expect(await writer.invoke('revisions', { ...target(3), version: 2 })).toMatchObject({ value: { items: [{ number: 1 }] } })
  const undo = { ...target(3), version: 2, changes: [1] }
  expect(await writer.invoke('undo_change', undo)).toMatchObject({ value: { status: 'saved', document: target(4).draft } })
  expect(ctx.documents.read(documentId)).toMatchObject({ content: first.content + ending, basisRefs: first.basisRefs })
  expect(await writer.invoke('undo_change', undo)).toMatchObject({ isError: true })
  expect(await writer.invoke('redo_change', { ...target(4), version: 2 })).toMatchObject({ value: { status: 'saved' } })
  expect(ctx.documents.read(documentId).content).toBe(second.content + ending)
  ctx.documents.save(documentId, second.content.replace(replacement, '雾散了。') + ending, { author: 'person', expectedVersion: 5 })
  const overlap = { ...target(6), version: 2 }
  expect(await writer.invoke('undo_change', overlap)).toMatchObject({ value: { status: 'conflicts' } })
  expect(await writer.invoke('undo_change', { ...overlap, choices: ['current'] })).toMatchObject({ value: { status: 'unchanged' } })
  approval.mockImplementationOnce(async () => {
    ctx.documents.save(documentId, '另一版', { author: 'person', expectedVersion: 6 })
    return 'allowed-once'
  })
  expect(await writer.invoke('undo_change', { ...overlap, choices: ['proposed'] })).toMatchObject({ isError: true })
  expect(ctx.documents.read(documentId)).toMatchObject({ content: '另一版', version: 7 })
})

it('助手经作者确认只改未完成正文，保留候选并拒绝确认后过期的修改', async () => {
  const { ctx, stream, openBoundAgent } = await createRealToolHost()
  const { invoke, scope } = await openBoundAgent('unfinished')
  const source = ctx.documents.create(scope, { kind: 'text', title: '原文', content: '海雾。', author: 'person' })
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  await invoke('publish', { ...method, formatVersion: 2 })
  const methodId = ctx.playbooks.listMethods(scope).items[0]!.id
  await invoke('create', { methodId, title: '雾海', source: { documentId: source.id, version: 1 } })
  const scriptId = ctx.playbooks.list(scope).items[0]!.id
  await invoke('episode_count', { scriptId, expectedRevision: 1, count: 2 })
  const position = ctx.playbooks.read(scriptId).focus
  const step = { scriptId, expectedRevision: 2, position }
  expect(await invoke('run', { ...step, requestId: 'first' })).toMatchObject({ isError: false })
  const candidateRunId = ctx.playbooks.read(scriptId).activeRun!.id
  await vi.waitFor(() => { expect(ctx.playbooks.reconcile(candidateRunId).state).toBe('awaiting_checkpoint') })
  const text = '雾港，雾港。'
  const stopped = Promise.withResolvers<undefined>()
  stream.mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text }
    await stopped.promise
  })
  const view = () => ctx.playbooks.read(scriptId, position)
  try {
    expect(await invoke('run', { ...step, requestId: 'second', candidateRunId, authorRequest: '精简' })).toMatchObject({ isError: false })
    const taskId = view().activeRun!.id
    await vi.waitFor(() => { expect(ctx.playbooks.reconcile(taskId).progress?.continuable).toBe(true) })
    await invoke('cancel_task', { taskId })
  } finally {
    stopped.resolve(undefined)
  }
  await vi.waitFor(() => { expect(view().unfinished?.text).toBe(text) })
  const runId = view().unfinished!.runId
  const readDraft = async () => {
    const { value } = await invoke('read', { view: 'unfinished', id: scriptId, position })
    return (value as { draft: object }).draft
  }
  const rewrite = { scriptId, position, draft: await readDraft(), original: '雾港', replacement: '灯塔', start: 3 }
  approval.mockClear()
  const save = vi.spyOn(ctx.documents, 'save')
  for (const invalid of [{ start: undefined }, { start: -1 }, { original: '' }, { original: '旧原文' },
    { draft: { ...rewrite.draft, runId: '' } }, { draft: { ...rewrite.draft, expectedRevision: 1 } }]) {
    expect(await invoke('rewrite_selection', { ...rewrite, ...invalid })).toMatchObject({ isError: true })
  }
  expect(approval).not.toHaveBeenCalled()
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('rewrite_selection', rewrite)).toMatchObject({ isError: true })
  expect(approval.mock.lastCall?.[0].reason).toContain('− 雾港\n+ 灯塔')
  expect(approval.mock.lastCall?.[1]).toBe('confirmation')
  expect(view().unfinished?.text).toBe(text)
  approval.mockImplementationOnce(async () => {
    ctx.playbooks.update(step, { kind: 'replaceUnfinished', position, runId, original: text, text: text + '作者补记' }, 'person')
    return 'allowed-once'
  })
  expect(await invoke('rewrite_selection', rewrite)).toMatchObject({ isError: true })
  expect(view().unfinished?.text).toBe(text + '作者补记')
  expect(await invoke('rewrite_selection', rewrite)).toMatchObject({ isError: true })
  expect(approval).toHaveBeenCalledTimes(2)
  const fresh = { ...rewrite, draft: await readDraft() }
  expect(await invoke('rewrite_selection', fresh)).toMatchObject({ value: { status: 'saved', runId } })
  expect(view()).toMatchObject({
    activeRun: { id: candidateRunId, state: 'awaiting_checkpoint' }, checkpoints: [],
    unfinished: { runId, text: '雾港，灯塔。作者补记' },
  })
  expect(save).not.toHaveBeenCalled()
  expect(stream).toHaveBeenCalledTimes(2)
})

it.each([0.2, 'unlimited'] as const)('真实 Host 按材料选择模块、写作并自动采纳，预算 %s 时不请求生成批准', async budget => {
  const { ctx, stream, openBoundAgent } = await createRealToolHost(budget)
  const model = { provider: ROUTE.provider, model: 'writer' }
  if (budget === 'unlimited') {
    vi.spyOn(ctx.llm, 'listProviders').mockReturnValue([{ id: model.provider, name: 'Local' }])
    vi.spyOn(ctx.llm, 'listModels').mockResolvedValue([{ provider: model.provider, id: model.model, name: 'Writer' }])
    vi.spyOn(ctx.llm, 'resolveModelInfo').mockImplementation(async (provider, id) => ({
      provider, id, name: id, inputModalities: ['text'],
      context: { contextWindow: 65536 }, defaultMaxTokens: 4096,
    }))
  }
  const { agent, invoke, scope } = await openBoundAgent('author')
  const source = ctx.documents.create(scope, { kind: 'text', title: '原文', content: '夜里传来钟声。', author: 'person' })
  ctx.documents.create(scope, { kind: 'text', title: '其他稿', content: '未选材料', author: 'person' })
  const stage = method.stages[0]!
  const module = { key: 'sound', name: '声音', activateWhen: ['有声音'], body: '描写音色', version: 4, isEnabled: true }
  expect(await invoke('publish', {
    ...method, formatVersion: 2, modules: [module, { ...module, key: 'off', body: '已停用', isEnabled: false }],
    stages: [{
      ...stage, instruction: '突出环境', openingMessage: '欢迎语', deliverable: '短文',
      steps: [{ ...stage.steps[0], model, modules: ['off'], mayActivate: ['sound'], checkpoint: 'auto_if_ready' }],
    }],
  })).toMatchObject({ isError: false })
  expect(await invoke('create', {
    methodId: ctx.playbooks.listMethods(scope).items[0]!.id, title: '入夜',
    source: { documentId: source.id, version: 1 },
  })).toMatchObject({ isError: false })
  const scriptId = ctx.playbooks.list(scope).items[0]!.id
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  ctx.playbooks.update({ scriptId, expectedRevision: 1 }, { kind: 'setEpisodeCount', count: 1, confirmed: false })
  stream.mockImplementationOnce(async function* () {
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"decisions":[{"key":"sound","activate":true}]}' } }
    yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const result = await invoke('run', {
    scriptId, expectedRevision: 2, position: { ...method.delivery, episode: 1 }, authorRequest: '只写一段', requestId: 'night',
  })
  expect(result).toMatchObject({
    isError: false,
    meta: budget === 'unlimited' ? { model } : { model: ROUTE, warning: '指定模型在本机不可用，已跟随作品模型。' },
  })
  expect(agent.model.current()).toMatchObject(ROUTE)
  await vi.waitFor(() => { expect(ctx.playbooks.read(scriptId)).toMatchObject({ revision: 4, activeRun: null }) })
  expect(ctx.playbooks.read(scriptId).characterSync).toBeUndefined()
  const { documentId } = ctx.playbooks.handoff(scriptId, 1)
  expect(ctx.documents.history(documentId)[0]?.author).toBe('agent')
  expect(approval).not.toHaveBeenCalled()
  expect(stream).toHaveBeenCalledTimes(3)
  if (budget === 'unlimited') {
    const usageRows = ctx.huaDb.read(db => db.all(
      "SELECT model_key, quantity, currency, cost_ref FROM usage_records WHERE call_ref GLOB 'chain:*' AND metric='token' ORDER BY quantity",
    ))
    expect(usageRows).toEqual([
      { model_key: 'hua-mock/writer', quantity: 80, currency: null, cost_ref: null },
      { model_key: 'hua-mock/mock-model', quantity: 101, currency: null, cost_ref: null },
      { model_key: 'hua-mock/writer', quantity: 150, currency: null, cost_ref: null },
    ])
  }
  expect(await chains.readChainInputSnapshots(agent.session)).toHaveLength(0)
  const snapshots = await chains.readChainInputSnapshots(ctx.agents.get(playbooks.writingSessionId(scriptId))!.session)
  expect(ctx.huaDb.read(db => db.get(`SELECT json_extract(input_json, '$.initiator.author') AS author
    FROM chain_runs WHERE idempotency_key LIKE 'ply:characters:%'`))).toEqual({ author: 'agent' })
  expect(snapshots).toHaveLength(3)
  expect(JSON.stringify(snapshots[2]?.request)).toContain('Extract only named story characters')
  expect(JSON.stringify(snapshots[0]?.request)).not.toContain('描写音色')
  const sent = JSON.stringify(snapshots[1]?.request)
  for (const value of ['突出环境', '钟声', '只写一段', '描写音色', '短文']) expect(sent).toContain(value)
  expect(sent).not.toMatch(/未选材料|已停用|欢迎语/)
})

it('会话选中已有画布后可以写作，原有主会话与本会话主画布保持不变', async () => {
  const { ctx, openBoundAgent } = await createRealToolHost('unlimited')
  const original = await openBoundAgent('original')
  const writer = await openBoundAgent('guest')
  ctx.canvasSelection.select(ctx.canvas, writer.agent.session, original.canvasId, 'open')
  expect(await writer.invoke('publish', method)).toMatchObject({ isError: false })
  expect(ctx.playbooks.listMethods(original.scope).items).toHaveLength(1)
  expect(ctx.playbooks.listMethods(writer.scope).items).toHaveLength(1)
  expect(ctx.canvas.get(original.canvasId).sessionId).toBe(original.agent.session.id)
  expect(ctx.canvas.canvasForSession(writer.agent.session.id)).toBe(writer.canvasId)
})

async function autoWriter(budget: number) {
  const host = await createRealToolHost(budget)
  const { ctx, openBoundAgent } = host
  const writer = await openBoundAgent('auto-writer')
  const sourceDoc = ctx.documents.create(writer.scope, {
    kind: 'text',
    title: '原文',
    content: '海雾弥漫，灯塔闪烁。',
    author: 'person',
  })
  await writer.invoke('publish', method)
  const methodId = ctx.playbooks.listMethods(writer.scope).items[0]!.id
  await writer.invoke('create', {
    methodId,
    title: '灯塔',
    source: { documentId: sourceDoc.id, version: 1 },
  })
  const scriptId = ctx.playbooks.list(writer.scope).items[0]!.id
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  await writer.invoke('episode_count', { scriptId, expectedRevision: 1, count: 2 })

  ctx.huaPolicy.setDirect(writer.agent.session, true)
  return { ...host, writer, scriptId }
}

it.each([
  ['QUOTA', 'writeQuota', 'failed'],
  ['TIMEOUT', 'writeTimeout', 'outcome_unknown'],
  ['TRANSPORT', 'writeOffline', 'outcome_unknown'],
] as const)('助手连写遇到 %s 只发总任务通知，查询与通知给出同一次写作的原因', async (code, key, pauseReason) => {
  const { ctx, writer, scriptId, stream, jobs, wait } = await autoWriter(0.45)
  stream.mockImplementationOnce(async function* () {
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'error', failure: { code, message: '服务商原始消息' } } }
  })
  const started = await writer.invoke('auto_write', {
    scriptId, expectedRevision: 2, stageId: 'drafts', toEpisode: 2, requestId: 'real-auto-failure',
  })
  expect(started.isError).toBe(false)
  const summary = jobs.filter(job => job.kind === 'hua-playbook-auto-write')
  expect(summary).toHaveLength(1)
  const reason = playbooks.writingReasons[key]
  const outcome = await summary[0]!.done
  expect(outcome.status).toBe('failed')
  expect(outcome.detail).toContain(key + ' ' + reason)
  const step = jobs.find(job => job.kind !== 'hua-playbook-auto-write')!
  expect(wait.mock.calls.map(([id]) => id)).toEqual([step.id])
  const auto = ctx.playbooks.read(scriptId).autoWrite!
  const report = { runId: auto.currentRunId, reason, pauseReason }
  expect(await writer.invoke('read', { view: 'script', id: scriptId })).toMatchObject({ value: { autoWrite: report } })
  expect(await writer.invoke('check_task', { taskId: auto.id })).toMatchObject({ meta: report })
  expect(stream).toHaveBeenCalledOnce()
})

it('真实 Host 下 playbook_auto_write 连续推进多集并在后续预算不足时停在对应集', async () => {
  // 预算 0.25 CNY：连写 2 集汇总估价约 0.232768 CNY 可放行；第 1 集入账后再模拟额外用量即可验证中途预算耗尽停在第 2 集。
  const { ctx, stream, writer, scriptId } = await autoWriter(0.25)
  const started = await writer.invoke('auto_write', {
    scriptId,
    expectedRevision: 2,
    stageId: 'drafts',
    toEpisode: 2,
    requestId: 'real-auto-1',
  })
  expect(started).toMatchObject({ isError: false, value: { status: 'running', fromEpisode: 1, toEpisode: 2 } })
  await vi.waitFor(() => {
    expect(ctx.playbooks.read(scriptId).autoWrite).toBeUndefined()
    expect(ctx.playbooks.read(scriptId).characterSync).toBeUndefined()
  })
  expect(stream).toHaveBeenCalledTimes(3)
  expect(ctx.playbooks.handoff(scriptId, 1)).toBeDefined()
  expect(ctx.playbooks.handoff(scriptId, 2)).toBeDefined()

  // 追加到 4 集并在中途由其他会话消耗预算，连写停在预算不足的集上。
  await writer.invoke('episode_count', { scriptId, expectedRevision: 5, count: 4 })
  let calls = 0
  stream.mockImplementation(async function* () {
    calls += 1
    if (calls === 1) {
      usage.recordUsage(ctx, {
        sessionId: playbooks.writingSessionId(scriptId),
        callRef: `extra-spend-${uuidv7()}`,
        source: 'byok',
        modelKey: 'hua-mock/mock-model',
        metric: 'token',
        quantity: 1000,
        currency: 'CNY',
        costRef: 0.4,
        latencyMs: 10,
        outcome: 'succeeded',
      })
    }
    const text = `# 第 ${String(calls + 2)} 集\n\n灯塔再亮。`
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const secondAuto = await writer.invoke('auto_write', {
    scriptId,
    expectedRevision: 6,
    stageId: 'drafts',
    toEpisode: 4,
    requestId: 'real-auto-2',
  })
  expect(secondAuto.isError).toBe(false)
  await vi.waitFor(() => {
    expect(ctx.playbooks.read(scriptId).autoWrite).toMatchObject({
      state: 'paused',
      pauseReason: 'budget_exceeded',
      errorCode: 'HUA_PLY_BUDGET_EXCEEDED',
      writtenEpisodes: [3],
      position: { episode: 4 },
    })
  })
  await vi.waitFor(() => {
    expect(ctx.playbooks.read(scriptId).characterSync).toMatchObject([{ state: 'failed', reason: 'budget_exceeded' }])
  })
  expect(calls).toBe(1)
})
