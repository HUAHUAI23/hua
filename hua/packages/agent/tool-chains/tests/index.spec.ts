import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { readChainInputSnapshots, type ChainRunId, type ChainSnapshot } from '@hua/chains'
import { newDocumentId } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { assert, expect, it, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
import * as toolChains from '../src/index.ts'
import { assetCandidateId, createChainToolHost, route } from './fixture.ts'

const scriptArgs = { title: '雨夜', instruction: '写一场雨夜重逢' }

async function recordedHost(text: string) {
  const host = await createChainToolHost({ local: 'priced' })
  const { llm } = host.ctx
  vi.spyOn(llm, 'resolveModelInfo').mockResolvedValue({
    provider: route.provider, id: route.model, name: route.model, inputModalities: ['text'],
  })
  vi.spyOn(llm, 'stream').mockImplementation(async function* () {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 60 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  return host
}

async function setup(local = false) {
  const host = await createChainToolHost({ local })
  const agent = await host.openAgent('creator')
  const canvas = host.ctx.canvas.create({ title: '创作' })
  host.ctx.canvas.bindSession(canvas.id, agent.session.id)
  const call = (name: string, args: object) => host.invoke(agent, name, args)
  return { ...host, agent, call, scope: { kind: 'canvas', id: canvas.id } as const }
}

it('按能力注册九个创作工具和十四个提示词工具，拒绝混入其他动作、跨画布或自报授权', async () => {
  const { ctx, agent, call, startJob } = await setup(true)
  const tools = ctx.tools.getAll(agent)
  const promptReads = ['prompt_pack_export', 'prompt_pack_list', 'prompt_pack_preview', 'prompt_pack_read']
  const promptDrafts = [
    'prompt_module_add', 'prompt_module_delete', 'prompt_module_edit', 'prompt_module_move',
    'prompt_pack_activate', 'prompt_pack_copy', 'prompt_pack_create', 'prompt_pack_delete', 'prompt_pack_import', 'prompt_pack_rename',
  ]
  const creation = [
    'compile_shots', 'extract_assets', 'review_shots', 'revise_script', 'revise_storyboard',
    'set_style', 'watch_video', 'write_script', 'write_storyboard',
  ]
  expect(tools.map(t => t.name).sort()).toEqual(['cancel_task', 'check_task', ...creation, ...promptReads, ...promptDrafts].sort())
  for (const name of promptReads) {
    expect(ctx.huaTools.get(name, agent)).toMatchObject({ kind: 'instant', sideEffect: 'read' })
  }
  for (const name of promptDrafts) {
    expect(ctx.huaTools.get(name, agent)).toMatchObject({ kind: 'instant', sideEffect: 'draft' })
  }
  for (const tool of tools.filter(t => creation.includes(t.name))) {
    const local = tool.name === 'compile_shots'
    const readOnly = tool.name === 'watch_video' || tool.name === 'review_shots'
    expect(ctx.huaTools.get(tool.name, agent)).toEqual({
      kind: local ? 'instant' : 'job',
      sideEffect: readOnly ? 'read' : 'draft',
      requires: ['canvas', 'chains', local ? 'chainPreview' : 'chainSpend'],
      produces: ['chain-run'],
    })
    expect(tool.description.split('。').filter(Boolean).length).toBeLessThanOrEqual(3)
    expect(Object.keys(tool.parameters.properties ?? {})).not.toContain('chain')
  }
  for (const key of ['scope', 'chain', 'intent', 'approval', 'idempotencyKey', 'draft', 'canvasId']) {
    expect((await call('write_script', { ...scriptArgs, [key]: 'x' })).isError).toBe(true)
  }
  expect((await call('watch_video', { segments: [] })).isError).toBe(true)
  expect((await call('revise_script', scriptArgs)).isError).toBe(true)
  expect(startJob).not.toHaveBeenCalled()
})

it('普通会话可在自动创建的画布中写剧本，不占用主会话', async () => {
  const content = '# 第一场 雨夜\n\n久别的朋友在雨里重逢。'
  const { ctx, openAgent, invoke, documents } = await recordedHost(content)
  const chat = await openAgent('unbound')
  const result = await invoke(chat, 'write_script', scriptArgs)
  expect(result.isError, JSON.stringify(result)).toBe(false)
  expect(result.value).toMatchObject({
    status: 'succeeded', meta: { chain: 'screenplay', status: 'succeeded' },
    result: { usage: { metrics: { inputTokens: 120, outputTokens: 60 } } },
  })
  const id = ctx.canvasSelection.current(ctx.canvas, chat.session)
  assert.isDefined(id)
  expect(ctx.canvas.canvasForSession(chat.session.id)).toBeUndefined()
  const scripts = documents.list({ kind: 'canvas', id }, { kind: 'script' })
  expect(scripts).toMatchObject([{ title: scriptArgs.title }])
  const documentId = scripts[0]!.id
  expect(result.value).toMatchObject({ receipt: { kind: 'document', documentId, version: 1 } })
  expect(documents.read(documentId)).toMatchObject({ version: 1, author: 'agent', content })
  expect(await readChainInputSnapshots(chat.session)).toHaveLength(1)
})

it('新建与改稿返回文档版本和镜号，原稿保留，跨域读取被拒绝', async () => {
  const { ctx, call, documents, scope } = await setup()
  const approval = vi.spyOn(ctx.approval, 'request')
  const first = await call('write_script', scriptArgs)
  const id = documents.list(scope)[0]!.id
  const draft = { documentId: id, version: 1 }
  expect(first.value).toMatchObject({ receipt: { kind: 'document', ...draft } })
  const revised = await call('revise_script', { draft, instruction: '缩短对白' })
  expect(revised.value).toMatchObject({ receipt: { documentId: id, version: 2 } })
  expect(documents.history(id)).toHaveLength(2)
  const script = { documentId: id, version: 2 }
  const board = await call('write_storyboard', { script, title: '雨夜分镜' })
  const boardId = documents.list(scope, { kind: 'storyboard' })[0]!.id
  expect(board.value).toMatchObject({
    receipt: { documentId: boardId, version: 1 }, result: { shots: [{ shotId: 's01' }, { shotId: 's02' }] },
  })
  const revise = await call('revise_storyboard', {
    script, draft: { documentId: boardId, version: 1 }, instruction: '第二镜改成远景',
  })
  expect(revise.value).toMatchObject({ receipt: { documentId: boardId, version: 2 } })
  const other = ctx.canvas.create({ title: '另一画布' })
  const foreign = documents.create({ kind: 'canvas', id: other.id }, { kind: 'script', title: '别处', content: '私有', author: 'person' })
  const denied = await call('extract_assets', { script: { documentId: foreign.id, version: 1 } })
  expect(denied.isError).toBe(true)
  expect(JSON.stringify(denied)).not.toContain('私有')
  expect(approval).not.toHaveBeenCalled()
})

it('生成期间手改，保留当前版本和运行中的新稿并告知冲突', async () => {
  const { ctx, call, documents, scope } = await setup()
  const doc = documents.create(scope, { kind: 'script', title: '开场', content: '草稿', author: 'person' })
  const apply = ctx.chains.apply.bind(ctx.chains)
  vi.spyOn(ctx.chains, 'apply').mockImplementationOnce((...args) => {
    documents.save(doc.id, '手改内容', { expectedVersion: 1, author: 'person' })
    return apply(...args)
  })
  const answer = await call('revise_script', { draft: { documentId: doc.id, version: 1 }, instruction: '改写开场' })
  expect(answer.value).toHaveProperty('status', 'not_applied')
  expect(answer.value).toHaveProperty('summary', expect.stringContaining('手改已保留'))
  const { runId } = answer.value as { runId: ChainRunId }
  const outcome = ctx.chains.outcome(runId)
  expect(outcome).toHaveProperty('candidate.content', expect.stringContaining('雨夜'))
  expect(outcome?.receipts).toEqual([])
  expect(documents.read(doc.id)).toMatchObject({ version: 2, content: '手改内容' })
})

it('卡片逐项采纳资产，实际引用键可从作用域清单读回', async () => {
  const { ctx, call, documents, storyAssets, scope } = await setup()
  const doc = documents.create(scope, { kind: 'script', title: '雨夜', content: '林雾撑伞，霓虹巷口', author: 'person' })
  const answer = await call('extract_assets', { script: { documentId: doc.id, version: 1 } })
  expect(answer.value).toMatchObject({ meta: { chain: 'assets_extract', application: 'direct', receiptCount: 0 } })
  expect(storyAssets.list(scope)).toHaveLength(0)
  const { runId } = answer.value as { runId: ChainRunId }
  const selected = ctx.chains.apply(runId, { kind: 'asset', itemId: assetCandidateId('cand-1') }, { author: 'person' })
  expect(selected).toMatchObject({ kind: 'asset', refKey: storyAssets.list(scope)[0]!.refKey })
  expect(storyAssets.list(scope)).toHaveLength(1)
})

it.each(['主画布', '无主会话的独立画布', '其他会话的项目画布'])('从%s切走后只有发起会话可在卡片中读取和采纳资产', async target => {
  const { ctx, openAgent, invoke, documents, storyAssets } = await recordedHost(JSON.stringify({
    assets: [{ ref: 'boat', assetType: 'prop', name: '小船', description: '木船', evidence: '小船' }],
  }))
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const chat = await openAgent('chat')
  const other = await openAgent('other')
  const projectId = target === '其他会话的项目画布' ? newProjectId() : undefined
  const { id } = ctx.canvas.create({ title: '渡口', ...(projectId && { projectId }) })
  if (projectId) ctx.canvas.bindSession(id, other.session.id)
  if (target === '主画布') ctx.canvas.bindSession(id, chat.session.id)
  else ctx.canvasSelection.select(ctx.canvas, chat.session, id, 'open')
  const original = ctx.canvas.get(id)
  ctx.canvasSelection.select(ctx.canvas, other.session, id, 'open')
  const scope = projectId ? { kind: 'project', id: projectId } as const : { kind: 'canvas', id } as const
  const script = documents.create(scope, { kind: 'script', title: '渡口', content: '小船靠岸。', author: 'person' })
  const result = await invoke(chat, 'extract_assets', { script: { documentId: script.id, version: 1 } })
  expect(result.value).toMatchObject({ status: 'succeeded', meta: { chain: 'assets_extract', receiptCount: 0 } })
  const { runId } = result.value as { runId: ChainRunId }
  const next = ctx.canvas.create({ title: '切换后' })
  ctx.canvasSelection.select(ctx.canvas, chat.session, next.id, 'open')
  const watch = async (sessionId: SessionId) => {
    const stream = await ctx.typertGateway.stream({ namespace: 'chains', method: 'watch', args: { sessionId, runId }, peer })
    return stream[Symbol.asyncIterator]()
  }
  const stream = await watch(chat.session.id)
  try {
    const { run, outcome } = (await stream.next()).value as ChainSnapshot
    expect(run).toMatchObject({ id: runId, status: 'succeeded', scope })
    assert(outcome?.status === 'succeeded' && outcome.candidate.chain === 'assets_extract')
    expect(outcome.candidate.items).toMatchObject([{ input: { name: '小船' } }])
    const selection = { kind: 'asset', itemId: outcome.candidate.items[0]!.itemId }
    const apply = (sessionId: SessionId) => ctx.typertGateway.invoke({
      namespace: 'chains', method: 'apply', args: { sessionId, runId, selection }, peer,
    })
    const forbidden = { code: 'HUA_CHAIN_FORBIDDEN' }
    await expect((await watch(other.session.id)).next()).rejects.toMatchObject(forbidden)
    await expect(apply(other.session.id)).rejects.toMatchObject(forbidden)
    if (target !== '主画布') {
      for (const method of ['get', 'outcome', 'cancel']) {
        await expect(ctx.typertGateway.invoke({
          namespace: 'chains', method, args: { sessionId: chat.session.id, runId }, peer,
        })).rejects.toMatchObject(forbidden)
      }
    }
    const changed = vi.spyOn(ctx.canvas, 'get').mockReturnValue({ ...original, projectId: newProjectId() })
    await expect((await watch(chat.session.id)).next()).rejects.toMatchObject(forbidden)
    await expect(apply(chat.session.id)).rejects.toMatchObject(forbidden)
    changed.mockRestore()
    expect(storyAssets.list(scope)).toHaveLength(0)
    const receipt = await apply(chat.session.id)
    expect(receipt).toMatchObject({ ...selection, runId })
    expect((await stream.next()).value).toMatchObject({ outcome: { receipts: [receipt] } })
    expect(await apply(chat.session.id)).toEqual(receipt)
    expect(storyAssets.list(scope)).toMatchObject([{ name: '小船' }])
    expect(storyAssets.list({ kind: 'canvas', id: next.id })).toHaveLength(0)
    expect(ctx.canvas.get(id).sessionId).toBe(original.sessionId)
    expect(ctx.canvas.canvasForSession(chat.session.id)).toBe(target === '主画布' ? id : undefined)
  } finally {
    await stream.return?.()
  }
})

it('新写与修订前把默认模型或用户所选配置的普通和参考图秒数交给写作模型', async () => {
  const { ctx, documents, openAgent, invoke } = await recordedHost('#shot 1 [sh_aaaa]\nduration: 8s\n---\n船靠岸')
  const agent = await openAgent('writer')
  const { id } = ctx.canvas.create({ title: '创作' })
  ctx.canvas.bindSession(id, agent.session.id)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'video',
    choice: { model: 'video', params: { resolution: '720p', durationSeconds: 6 } } }], { author: 'person', clientId: 'test' })
  const scope = { kind: 'canvas', id } as const
  const doc = documents.create(scope, { kind: 'script', title: '渡口', content: '小船靠岸。', author: 'person' })
  const script = { documentId: doc.id, version: 1 }
  const spec = ctx.generation.spec.bind(ctx.generation)
  vi.spyOn(ctx.generation, 'spec').mockImplementation(key => ({
    ...spec(key),
    ui: { defaults: { durationSeconds: 6 }, fields: [{
      key: 'durationSeconds', label: '时长', section: 'basic', kind: 'integer', min: 4, max: 8, step: 2,
      durationLimits: [{ resolution: '1080p', values: [8] }, { referenceImages: true, values: [8] }],
    }] },
  }))
  const created = await invoke(agent, 'write_storyboard', { script, title: '分镜' })
  expect(created.value, JSON.stringify(created)).toHaveProperty('receipt.version', 1)
  const draft = { documentId: documents.list(scope, { kind: 'storyboard' })[0]!.id, version: 1 }
  const revision = { script, draft, instruction: '换成远景', video: { params: { resolution: '1080p' } } }
  expect((await invoke(agent, 'revise_storyboard', revision)).isError).toBe(true)
  const revised = await invoke(agent, 'revise_storyboard', { ...revision, userOverride: true })
  expect(revised.value, JSON.stringify(revised)).toHaveProperty('receipt.version', 2)
  const snapshots = await readChainInputSnapshots(agent.session)
  expect(snapshots).toHaveLength(2)
  for (const [index, { request }] of snapshots.entries()) {
    const message = request.messages[0]
    assert(message?.role === 'user' && message.content[0]?.type === 'text')
    const input: unknown = JSON.parse(message.content[0].text)
    expect(input).toMatchObject({ videoTiming: { seconds: index ? [8] : [4, 6, 8], referenceImageSeconds: [8] } })
    expect(input).not.toHaveProperty('videoTiming.fallback')
    expect(input).not.toHaveProperty('video')
  }
})

it.each(['卡片', '助手'])('%s整批调整原计划并重验，刷新后确认只插入一次，原分镜不变', async entry => {
  const { call, ctx, agent, documents, scope, startJob } = await setup(true)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const shotIds = ['sh_aaaa', 'sh_bbbb', 'sh_cccc']
  const content = [2, 3, 6].map((n, i) => `#shot ${i + 1} [${shotIds[i]}]\nduration: ${n}s\n---\n渡口${i}`).join('\n\n')
  const doc = documents.create(scope, { kind: 'storyboard', title: '渡口', content, author: 'person' })
  const args = { storyboard: { documentId: doc.id, version: 1 }, shotIds, video: { model: 'video' } }
  const spec = ctx.generation.spec.bind(ctx.generation)
  vi.spyOn(ctx.generation, 'spec').mockImplementation(key => ({
    ...spec(key), ui: { defaults: { durationSeconds: 8 }, fields: [{
      key: 'durationSeconds', label: '时长', section: 'basic', kind: 'integer', min: 4, max: 8, step: 2,
    }] },
  }))
  const first = await call('compile_shots', args)
  expect(first.value).toMatchObject({ status: 'not_applied', result: { blockedShotIds: shotIds.slice(0, 2) } })
  const { runId, summary } = first.value as { runId: ChainRunId; summary: string }
  expect(summary).toContain('adjustRunId=' + runId)
  expect(summary).toContain('"availableDurationSeconds":[4,6,8]')
  const sessionId = agent.session.id
  const invoke = (method: string, extra = {}) => ctx.typertGateway.invoke({ namespace: 'chains', method, args: { sessionId, runId, ...extra }, peer })
  const adjusted = { candidate: { graph: { items: [4, 4, 6].map(durationSeconds => ({
    report: { durationSeconds, adjustments: [] }, nodes: [{ params: { durationSeconds } }],
  })) } } }
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(0)
  if (entry === '卡片') {
    await expect(invoke('adjustDurations', { sessionId: SessionId('other') })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
    const watch = async () => (await ctx.typertGateway.stream({ namespace: 'chains', method: 'watch', args: { sessionId, runId }, peer }))[Symbol.asyncIterator]()
    const stream = await watch()
    await stream.next()
    const updated = await invoke('adjustDurations')
    expect(updated).toMatchObject({ outcome: adjusted })
    expect((await stream.next()).value).toEqual(updated)
    await stream.return?.()
    const resumed = await watch()
    expect((await resumed.next()).value).toEqual(updated)
    await resumed.return?.()
    expect(await invoke('adjustDurations')).toEqual(updated)
    expect(ctx.canvas.read(scope.id).nodes).toHaveLength(0)
    const apply = () => invoke('apply', { selection: { kind: 'all' } })
    const receipt = await apply()
    expect(receipt).toMatchObject({ kind: 'plan', runId })
    expect(await apply()).toEqual(receipt)
  } else {
    expect((await call('compile_shots', { ...args, shotIds: [shotIds[0]], adjustRunId: runId })).isError).toBe(true)
    const retry = () => call('compile_shots', { ...args, adjustRunId: runId })
    const applied = await retry()
    expect(applied.value, JSON.stringify(applied)).toMatchObject({ runId, receipt: { kind: 'plan' } })
    expect((await retry()).value).toMatchObject({ runId, receipt: { kind: 'plan' } })
  }
  expect(ctx.chains.outcome(runId)).toMatchObject(adjusted)
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(3)
  expect(documents.read(doc.id)).toMatchObject({ content, version: 1 })
  expect(startJob).not.toHaveBeenCalled()
})

it('沿用画布模型与画幅，逐镜保留时长并阻止自动截短', async () => {
  const { call, ctx, documents, scope } = await setup(true)
  ctx.canvas.apply(scope.id, [{ op: 'set_generation_default', kind: 'video',
    choice: { model: 'video', params: { resolution: '720p', ratio: '16:9', durationSeconds: 8 } } }], { author: 'person', clientId: 'test' })
  const content = '#shot 1 [sh_aaaa]\nduration: 4s\n---\n渡口空镜\n\n#shot 2 [sh_bbbb]\nduration: 6s\n---\n船靠岸'
  const doc = documents.create(scope, { kind: 'storyboard', title: '渡口', content: content.replace('6s', '9s'), author: 'person' })
  const compile = (version: number) => call('compile_shots', {
    storyboard: { documentId: doc.id, version }, shotIds: ['sh_aaaa', 'sh_bbbb'],
  })
  const blocked = await compile(1)
  if (blocked.isError) throw new Error(blocked.error.message)
  expect(blocked.value).toMatchObject({ status: 'not_applied' })
  expect(JSON.stringify(blocked.value)).toContain('4、5、6、7、8')
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(0)
  documents.save(doc.id, content, { expectedVersion: 1, author: 'person' })
  expect((await compile(2)).value).toHaveProperty('receipt.kind', 'plan')
  const nodes = ctx.canvas.read(scope.id).nodes.map(node => node.data)
  for (const durationSeconds of [4, 6]) {
    expect(nodes).toContainEqual(expect.objectContaining({ model: 'video', params: { resolution: '720p', ratio: '16:9', durationSeconds } }))
  }
})

it('本地编译遇到阻塞时返回逐镜原因，成功时直接插入画布，不发起生成', async () => {
  const { call, ctx, documents, scope, startJob } = await setup(true)
  const content = '#shot 1 [sh_aaaa]\nduration: 4s\n---\n'
  const doc = documents.create(scope, { kind: 'storyboard', title: '渡口', content: content + '@char_lin 走向岸边', author: 'person' })
  const compile = (version: number) => call('compile_shots', {
    storyboard: { documentId: doc.id, version }, shotIds: ['sh_aaaa'], assets: { includeImages: true },
    video: { model: 'video', params: {} },
  })
  const blocked = await compile(1)
  expect(blocked.value).toMatchObject({ status: 'not_applied', result: { blockedShotIds: ['sh_aaaa'] } })
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(0)
  documents.save(doc.id, content + '渡口空镜', { expectedVersion: 1, author: 'person' })
  const ready = await compile(2)
  expect(ready.value).toHaveProperty('receipt.kind', 'plan')
  expect(ready.value).toHaveProperty('result.planId', expect.any(String))
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(1)
  expect(startJob).not.toHaveBeenCalled()
})

it('看片结果直接用于逐镜审阅，只返回报告', async () => {
  const { call, mediaIds } = await setup()
  const watch = await call('watch_video', { segments: [{ mediaId: mediaIds[0], fromMs: 0, toMs: 1200 }] })
  expect(watch.value).toMatchObject({ result: { observations: [{ observation: '第 1 段雨夜画面清晰' }] } })
  const { runId } = watch.value as { runId: ChainRunId }
  const review = await call('review_shots', {
    storyboard: { documentId: newDocumentId(), version: 1 }, shotIds: ['s01'], subject: { kind: 'watch', runId },
  })
  expect(review.value).toMatchObject({ result: { shots: [{ shotId: 's01', suggestions: ['提高 s01 逆光强度'] }] } })
  expect(review.value).not.toHaveProperty('receipt')
})

async function pendingScript() {
  const started = Promise.withResolvers<undefined>()
  const { ctx, openAgent, documents, invoke } = await createChainToolHost({
    executors: {
      screenplay: async (_, { signal }) => {
        started.resolve(undefined)
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => { resolve() }, { once: true })
        })
        return { status: 'cancelled', usage: { amount: 0, currency: 'CNY', metrics: {} }, diagnostics: [] }
      },
    },
  })
  const agent = await openAgent('stop')
  const canvas = ctx.canvas.create({ title: '停止' })
  ctx.canvas.bindSession(canvas.id, agent.session.id)
  const scope = { kind: 'canvas', id: canvas.id } as const
  return { agent, ctx, scope, openAgent, invoke, started: started.promise, documents }
}

it('统一任务工具只允许当前作用域查询和取消链运行', async () => {
  const { agent, ctx, scope, openAgent, invoke, started, documents } = await pendingScript()
  const other = await openAgent('other')
  ctx.canvas.bindSession(ctx.canvas.create({ title: '别处' }).id, other.session.id)
  const { id: taskId } = ctx.chains.run({
    scope, chain: 'screenplay', locale: 'zh-Hans', idempotencyKey: 'pending',
    intent: { instruction: scriptArgs.instruction, target: { kind: 'create', title: scriptArgs.title } },
  }, agent, agent.session.id)
  await started
  const args = { taskId }
  for (const name of ['check_task', 'cancel_task']) {
    expect(await invoke(other, name, args)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_TASK_NOT_FOUND' } },
    })
  }
  expect(await invoke(agent, 'check_task', args)).toMatchObject({
    value: { taskId, status: 'running', cost: { unknownSpend: true } },
  })
  expect(await invoke(agent, 'cancel_task', args)).toMatchObject({
    value: { taskId, status: 'cancelled', cost: { unknownSpend: false } },
    meta: { schema: 'hua.task.v1', taskId, status: 'cancelled' },
  })
  expect(ctx.chains.outcome(taskId)?.status).toBe('cancelled')
  expect(documents.list(scope)).toHaveLength(0)
})

it('停止工具时取消尚未结束的任务，迟到结果不写入文档', async () => {
  const { agent, ctx, scope, started, documents } = await pendingScript()
  const controller = new AbortController()
  const cancel = vi.spyOn(ctx.chains, 'cancel')
  const pending = executeModelToolFixture(ctx, {
    agent, name: 'write_script', arguments: scriptArgs, callId: ToolCallId('cancel'), signal: controller.signal,
  })
  await started
  controller.abort()
  await pending.catch((error: unknown) => {
    if (error !== controller.signal.reason) throw error
  })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(documents.list(scope)).toHaveLength(0)
})

it('恢复时复用已记录的回执、正文与卡片，不重跑模型或写入文档', async () => {
  const { agent, ctx, documents, scope } = await setup()
  const playback = new Playback({
    prompt: '写一场雨夜重逢', replies: [{ name: 'write_script', args: scriptArgs }, '已保存。'],
    tools: ['write_script'], errors: [],
  })
  const stop = ctx.llm.registerAdapter([route.provider], playback)
  const first = await replay(agent, playback)
  stop()
  expect(first.errors).toEqual([])
  const result = first.events.find(event => event.type === 'tool/result')
  expect(result?.data.meta).toMatchObject({ schema: 'hua.chain.read.v1', receiptCount: 1 })
  const run = vi.spyOn(ctx.chainSpend, 'run')
  const data = await ctx.sessionData.create(SessionId('restored'), {}, { seed: structuredClone(first.events) })
  const restored = await ctx.agents.createFromData(data, {
    mode: 'restore', setup: async scoped => { await scoped.plugin(toolChains) },
  })
  const messages = restored.agent.session.deriveMessages().filter(message => message.role === 'tool')
  expect(JSON.stringify(messages)).toContain(documents.list(scope)[0]!.id)
  expect(run).not.toHaveBeenCalled()
  expect(documents.list(scope)).toHaveLength(1)
})
