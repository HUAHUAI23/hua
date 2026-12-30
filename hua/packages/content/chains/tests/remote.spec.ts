/** 真 Gateway、画布绑定和本机存储，离线控制审批与 job 进度。 */
import { Context } from '@deepseek-ai/cordis'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { CanvasService } from '@hua/canvas'
import * as chains from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { newDocumentId } from '@hua/documents'
import { newCanvasId, newProjectId } from '@hua/ids'
import * as packs from '@hua/prompt-packs'
import { expect, it, onTestFinished, vi } from 'vitest'

const sessionId = SessionId('panel')
const canvasId = newCanvasId()
const scope = { kind: 'project', id: newProjectId() } as const
const input = {
  chain: 'screenplay', locale: 'zh-Hans', idempotencyKey: 'first',
  intent: { instruction: '开场', target: { kind: 'create', title: '渡口' } },
} as const
const usage = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }
const success = {
  status: 'succeeded', usage, diagnostics: [], candidate: { chain: 'screenplay', content: '晨雾', basisRefs: [] },
} as const
const selection = { kind: 'all' } as const

async function setup() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const canvas = {
    canvasForSession: vi.fn<CanvasService['canvasForSession']>(id => id === sessionId ? canvasId : undefined),
    get: vi.fn<CanvasService['get']>(() => ({
      id: canvasId, projectId: scope.id, sessionId, title: '渡口', createdAt: 1, updatedAt: 1,
    })),
    create: vi.fn(), list: vi.fn(), read: vi.fn(), bindSession: vi.fn(), apply: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), redoAgentCall: vi.fn(),
    fingerprint: vi.fn(), describeChanges: vi.fn(),
  }
  ctx.provide('canvas', canvas)
  const plugin = ctx.plugin(chains)
  await plugin
  await ctx.plugin(packs)
  const store = ctx.chainStore
  const approved = vi.fn(() => true)
  const service = {
    list: () => chains.chainDefinitions.map(definition => ({ ...definition, available: true as const })),
    estimate: vi.fn<chains.Chains['estimate']>(() => usage),
    run: vi.fn<chains.Chains['run']>((request, owner, session) => {
      if (owner || !session || !approved()) throw new chains.ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
      return store.reserve({ request, initiator: { author: 'person' }, packDigest: 'digest' }, session, usage.currency).run
    }),
    get: vi.fn<chains.Chains['get']>(id => store.get(id).run),
    findByKey: (domain, key) => store.findByKey(domain, key)?.run,
    cancel: vi.fn<chains.Chains['cancel']>(id => store.trySettle(id, 'cancelled').entry.run),
    outcome: vi.fn<chains.Chains['outcome']>(id => store.outcome(id)),
    apply: vi.fn<chains.Chains['apply']>((runId, item, origin) => {
      const reserved = store.beginApplication(runId, item, origin)
      if (reserved.state === 'applied') return reserved.receipt
      return store.commitApplication(reserved.id, { kind: 'document', runId, documentId: newDocumentId(), version: 1 })
    }),
  } satisfies chains.Chains
  ctx.provide('chainPreview', { preview: vi.fn(), adjustDurations: vi.fn() })
  ctx.provide('chains', service)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invoke = (method: string, args: Record<string, unknown> = {}) =>
    ctx.typertGateway.invoke({ namespace: 'chains', method, args: { sessionId, ...args }, peer })
  const watch = async (runId: chains.ChainRunId) => {
    const stream = await ctx.typertGateway.stream({ namespace: 'chains', method: 'watch', args: { sessionId, runId }, peer })
    return stream[Symbol.asyncIterator]()
  }
  return { ctx, canvas, service, store, approved, plugin, peer, invoke, watch }
}

it('Remote 不提供 Host 工具的报价与草稿入口', async () => {
  const { ctx, peer, invoke } = await setup()
  for (const [namespace, method] of [['chainSpend', 'prepareSpend'], ['chainPreview', 'preview']] as const) {
    await expect(invoke(method)).rejects.toMatchObject({ code: 'gateway/invocation-unavailable' })
    await expect(ctx.typertGateway.invoke({ namespace, method, args: {}, peer }))
      .rejects.toMatchObject({ code: 'gateway/invocation-unavailable' })
  }
})

it('只按已绑定的界面会话估价、审批和恢复运行，拒绝伪造身份、审批和域', async () => {
  const { invoke, approved, service, store } = await setup()
  await expect(invoke('list')).resolves.toHaveLength(7)
  await expect(invoke('list', { sessionId: 'missing' })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  await expect(invoke('estimate', { input })).resolves.toEqual(usage)
  expect(service.estimate).toHaveBeenCalledWith({ ...input, scope }, sessionId)
  await expect(invoke('run', { input, approved: true })).rejects.toMatchObject({ code: 'gateway/arguments-invalid' })
  for (const forged of [{ approved: true }, { scope }, { owner: 'agent' }, { intent: { ...input.intent, path: '/tmp/file' } }]) {
    await expect(invoke('run', { input: { ...input, ...forged } })).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  }
  expect(service.run).not.toHaveBeenCalled()
  approved.mockReturnValueOnce(false)
  await expect(invoke('run', { input })).rejects.toMatchObject({ code: 'HUA_CHAIN_APPROVAL_REQUIRED' })
  const { idempotencyKey } = input
  await expect(invoke('findByKey', { idempotencyKey })).resolves.toBeNull()
  const run = await invoke('run', { input })
  const runId = store.findByKey(scope, idempotencyKey)!.run.id
  expect(store.get(runId)).toMatchObject({ sessionId, request: { ...input, scope }, initiator: { author: 'person' } })
  await expect(invoke('findByKey', { idempotencyKey })).resolves.toEqual(run)
  await expect(invoke('get', { runId })).resolves.toEqual(run)
  await expect(invoke('outcome', { runId })).resolves.toBeNull()
  await expect(invoke('cancel', { runId })).resolves.toMatchObject({ status: 'cancelled' })
})

it('估价、运行和恢复均拒绝全空白幂等键，保留有效键的首尾空格', async () => {
  const { invoke, service } = await setup()
  const idempotencyKey = ' \t\n'
  for (const method of ['estimate', 'run']) {
    await expect(invoke(method, { input: { ...input, idempotencyKey } })).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  }
  await expect(invoke('findByKey', { idempotencyKey })).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  expect(service.estimate).not.toHaveBeenCalled()
  expect(service.run).not.toHaveBeenCalled()
  const key = ' first '
  const run = await invoke('run', { input: { ...input, idempotencyKey: key } })
  await expect(invoke('findByKey', { idempotencyKey: key })).resolves.toEqual(run)
  await expect(invoke('findByKey', { idempotencyKey: key.trim() })).resolves.toBeNull()
})

it('写作会话没有画布时只可订阅本工作区的作品候选稿', async () => {
  const { ctx, canvas, service, watch, invoke } = await setup()
  canvas.canvasForSession.mockReturnValue(undefined)
  ctx.canvas.projectForSession = () => scope.id
  const runId = chains.newChainRunId()
  const run: chains.ChainRun = {
    id: runId, seq: 1, stage: 'running', attempt: 1, jobId: null, scope,
    chain: 'screenplay', application: 'playbook', progress: { completed: 0, total: 1 }, status: 'running',
  }
  service.get.mockReturnValue(run)
  const stream = await watch(runId)
  expect((await stream.next()).value).toEqual({ run, outcome: null })
  await stream.return?.()
  service.get.mockReturnValueOnce({ ...run, application: 'direct' })
  await expect(invoke('get', { runId })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  ctx.canvas.projectForSession = () => newProjectId()
  await expect(invoke('outcome', { runId })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  expect(service.outcome).not.toHaveBeenCalled()
})

it('跨域和同项目其他画布均不能代为应用计划', async () => {
  const { invoke, service, watch } = await setup()
  const runId = chains.newChainRunId()
  const run: chains.ChainRun = {
    id: runId, seq: 3, stage: 'running', attempt: 1, jobId: null, scope: { kind: 'canvas', id: canvasId },
    chain: 'shots_compile', application: 'direct', progress: { completed: 1, total: 1 }, status: 'succeeded',
  }
  service.get.mockReturnValue(run)
  for (const method of ['get', 'outcome', 'cancel', 'apply', 'adjustDurations']) {
    const args = method === 'apply' ? { runId, selection } : { runId }
    await expect(invoke(method, args)).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  }
  await expect((await watch(runId)).next()).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  expect(service.cancel).not.toHaveBeenCalled()
  expect(service.outcome).not.toHaveBeenCalled()
  const other = newCanvasId()
  service.get.mockReturnValue({ ...run, scope, targetCanvasId: other })
  await expect(invoke('apply', { runId, selection })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  const compile = { ...input, chain: 'shots_compile', intent: {
    storyboard: { documentId: newDocumentId(), version: 1 }, shotIds: ['one'], assets: {},
    canvasId: other, video: { model: 'video', params: {} },
  } }
  await expect(invoke('run', { input: compile })).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  expect(service.apply).not.toHaveBeenCalled()
})

it('跳号与重连补读最新候选，应用后刷新回执，解绑后停止交付', async () => {
  const { invoke, store, ctx, watch, canvas, service } = await setup()
  const run = await invoke('run', { input })
  const runId = store.findByKey(scope, input.idempotencyKey)!.run.id
  const stream = await watch(runId)
  expect((await stream.next()).value).toEqual({ run, outcome: null })
  const pending = stream.next()
  const event = { scope, runId, seq: 1, stage: 'running', completed: 0, total: 1, attempt: 1 } as const
  ctx.emit('hua/chains/progress', event)
  ctx.emit('hua/chains/progress', { ...event, seq: 2, scope: { kind: 'canvas', id: canvasId } })
  await Promise.resolve()
  store.progress(runId, 0, usage)
  store.progress(runId, 0, usage, 2)
  ctx.emit('hua/chains/progress', { ...event, seq: 3, stage: 'repair', attempt: 2 })
  expect((await pending).value).toMatchObject({ run: { seq: 3, stage: 'repair' }, outcome: null })
  await stream.return?.()
  store.settle(runId, success)
  const resumed = await watch(runId)
  expect((await resumed.next()).value).toMatchObject({ run: { seq: 4 }, outcome: { ...success, receipts: [] } })
  await expect(invoke('apply', { runId, selection, origin: { author: 'agent' } })).rejects.toMatchObject({ code: 'gateway/arguments-invalid' })
  await expect(invoke('apply', { runId, selection: { ...selection, approved: true } })).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  const applied = resumed.next()
  const receipt = await invoke('apply', { runId, selection })
  expect(service.apply).toHaveBeenCalledExactlyOnceWith(runId, selection, { author: 'person' })
  expect((await applied).value).toMatchObject({ run: { seq: 5 }, outcome: { receipts: [receipt] } })
  await expect(invoke('outcome', { runId })).resolves.toMatchObject({ ...success, receipts: [receipt] })
  const revoked = resumed.next()
  canvas.canvasForSession.mockReturnValue(undefined)
  ctx.emit('hua/chains/settled', { scope, runId, seq: 6, state: 'succeeded' })
  await expect(revoked).rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
})

it('个人包 Remote 的三段预览使用执行链的协议与有序模块', async () => {
  const { ctx, peer } = await setup()
  const invoke = (method: string, args: Record<string, unknown> = {}) =>
    ctx.typertGateway.invoke({ namespace: 'promptPacks', method, args, peer })
  const pack = ctx.promptPacks.createPackage({ name: '分镜', description: '' })
  const key = { id: pack.id, chain: 'writing.storyboard', locale: 'zh-Hans' } as const
  const items = [{ name: '个人模块', content: '只拍背影', isEnabled: true }]
  await expect(invoke('replaceModules', { ...key, items, expectedRev: pack.rev })).resolves.toMatchObject({ status: 'saved' })
  const { activeRev } = ctx.promptPacks.catalog()
  await invoke('activatePackage', { id: pack.id, expectedRev: pack.rev + 1, activeRev })
  const protocols = chains.localChains.resolve('storyboard', key.locale).protocols
  const preview = await invoke('preview', key)
  expect(preview).toHaveProperty('system', expect.stringContaining(protocols.system.trim()))
  expect(preview).toHaveProperty('modules', expect.stringContaining('只拍背影'))
  expect(preview).toHaveProperty('output', expect.stringContaining(protocols.output.trim()))
  expect(preview).toHaveProperty('prompt', ctx.promptPacks.assemble(key.chain, key.locale, protocols))
})

it('提示词 Remote 仅允许修改模块正文和启用状态，订阅与 Host 共用修订', async () => {
  const { ctx, peer } = await setup()
  const args = { chain: 'writing.screenplay', locale: 'en' }
  const namespace = 'promptPacks'
  const invoke = (method: string, extra: object = {}) =>
    ctx.typertGateway.invoke({ namespace, method, args: { ...args, ...extra }, peer })
  const stream = await ctx.typertGateway.stream({ namespace, method: 'watch', args, peer })
  const iterator = stream[Symbol.asyncIterator]()
  expect((await iterator.next()).value).toEqual(await invoke('list'))
  const moduleKey = 'continuity'
  const version = () => {
    const { packageId, activeRev, rev } = ctx.promptPacks.list('writing.screenplay', 'en').find(item => item.key === moduleKey)!
    return { packageId, activeRev, rev }
  }
  const expected = version()
  const update = { content: 'continuity', isEnabled: false }
  await expect(invoke('save', { moduleKey, input: { ...update, system: 'forged' }, expected }))
    .rejects.toMatchObject({ code: 'HUA_PROMPT_PACK_INVALID_INPUT' })
  const saved = await invoke('save', { moduleKey, input: update, expected })
  expect((await iterator.next()).value).toContainEqual(saved)
  await expect(invoke('reset', { moduleKey, expected })).rejects.toMatchObject({ code: 'HUA_PROMPT_PACK_REV_CONFLICT' })
  await expect(invoke('reset', { moduleKey, expected: version() })).resolves.toMatchObject({ source: 'default', rev: 2 })
  await expect(invoke('assemble')).rejects.toThrow()
  await iterator.return?.()
})

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'chain-guest': { readonly kind: 'chain-guest' }
  }
}

it('即使 Gateway 放行方法，非所有者仍不能使用界面审批或读取本机提示词', async () => {
  const { ctx, service } = await setup()
  ctx.remoteAccess.registerPolicy('chain-guest', {
    bindings: () => [{
      role: { name: 'guest', resource: 'global', actions: ['chains/run', 'promptPacks/list'] },
      resource: { kind: 'global' },
    }],
  })
  const peer = new Peer(ctx, { principal: { kind: 'chain-guest' } })
  await expect(ctx.typertGateway.invoke({ namespace: 'chains', method: 'run', args: { sessionId, input }, peer }))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  expect(service.run).not.toHaveBeenCalled()
  await expect(ctx.typertGateway.invoke({
    namespace: 'promptPacks', method: 'list', args: { chain: 'writing.screenplay', locale: 'en' }, peer,
  })).rejects.toMatchObject({ code: 'HUA_PROMPT_PACK_FORBIDDEN' })
})

it.each(['peer', 'plugin'])('%s 关闭会结束等待中的订阅，不取消链任务', async source => {
  const { invoke, store, watch, plugin, peer, service } = await setup()
  await invoke('run', { input })
  const runId = store.findByKey(scope, input.idempotencyKey)!.run.id
  const stream = await watch(runId)
  await stream.next()
  const pending = stream.next()
  if (source === 'peer') {
    const cancelled = expect(pending).rejects.toMatchObject({ code: 'gateway/cancelled' })
    await peer.dispose()
    await cancelled
  } else {
    await plugin.dispose()
    expect((await pending).done).toBe(true)
  }
  expect(service.cancel).not.toHaveBeenCalled()
})
