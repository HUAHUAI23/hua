/** PlaybooksController Remote 适配、Host 作者/域解析、越权拦截、断线重订与按修订补读测试。 */
import { Context, Service } from '@deepseek-ai/cordis'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { remoteMethods, type PeerScope, type Principal } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import {
  chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest,
} from '@hua/chains'
import { TaskInitiatorSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { createFakeDocuments, type DocumentScope } from '@hua/documents'
import { newCanvasId, uuidv7, type ProjectId } from '@hua/ids'
import {
  createFakePlaybooks,
  createPlaybookCatalog,
  PLAYBOOK_MIGRATIONS,
  getPlaybookRemoteContext,
  PlaybooksController,
  PlaybookScriptSync,
  type MethodDefinition,
  type PlaybookChanged,
  type PlaybookCheckpointEvent,
  type PlaybookRunEvent,
  type Playbooks,
  type PlaybooksControllerStreamOptions,
  type PlaybookWatchFrame,
  type PlaybookWatchRequest,
  type Position,
  type Quote,
  type RequestId,
  type ResolvedPlaybookAccess,
  type RunView,
  type ScriptId,
  type ScriptView,
  type StageId,
  type Step,
  type StepId,
} from '@hua/playbooks'
import { expect, it, onTestFinished, vi } from 'vitest'

const stageId = brandString<StageId>('drafts')
const stepId = brandString<StepId>('write')
const METHOD_DEF: MethodDefinition = {
  name: '逐集写作',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId, stepId },
  stages: [{
    id: stageId,
    title: '初稿',
    episodic: { batchSize: 2, resumeStep: stepId, continuity: 1 },
    steps: [{
      id: stepId,
      title: '剧本',
      instruction: '按原文写一集',
      scope: 'episode',
      context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }],
    }],
  }],
}
const COST = { currency: 'CNY', amount: 2, metrics: { calls: 1 } } as const
const AGENT_ORIGIN = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'sess-1', callId: 'call-1' })
const PERSON_ORIGIN = TaskInitiatorSchema.parse({ author: 'person' })

const nextRequestId = () => brandString<RequestId>(uuidv7())
const stepOf = (view: ScriptView): Step => ({
  scriptId: view.id,
  expectedRevision: view.revision,
  ...view.focus,
})

function unused(): never {
  throw new Error('剧本链不得调用其他写入目标')
}

interface HostHarnessOptions {
  readonly resolveContext?: (peer: PeerScope) => ResolvedPlaybookAccess | undefined
  readonly stream?: PlaybooksControllerStreamOptions
  readonly suppressEvents?: { current: boolean }
}

async function createHostHarness(options: HostHarnessOptions = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })

  const policy = { allowed: true, approved: true }
  const documents = createFakeDocuments()
  const secretContent = '机密正文：夜雨车站第一场'
  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source, continuity = [] } = request.intent
    const basisRefs = [...(source ? [source] : []), ...continuity]
    return {
      status: 'succeeded',
      usage: COST,
      diagnostics: [],
      candidate: { chain: 'screenplay', content: secretContent, basisRefs },
    }
  })
  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
    key,
    execute,
    protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
  })))
  const { chains, playbooks: privileged } = createFakeChains({
    registry,
    canAccess: scope => {
      const remote = getPlaybookRemoteContext()
      return remote ? remote.canAccess(scope) : policy.allowed
    },
    quote: () => COST,
    approved: () => true,
    targets: {
      documents,
      storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused },
      insertPlan: unused,
      generation: { spec: unused },
      resolveBinding: unused,
    },
  })

  const applySpy = vi.fn(privileged.apply.bind(privileged))
  const runSpy = vi.fn(privileged.run.bind(privileged))
  const suppress = options.suppressEvents ?? { current: false }

  const service: Playbooks = createFakePlaybooks({
    documents,
    chains,
    playbookChains: { run: runSpy, apply: applySpy },
    canAccess: scope => {
      const remote = getPlaybookRemoteContext()
      return remote ? remote.canAccess(scope) : policy.allowed
    },
    approved: (quote: Quote) => {
      const remote = getPlaybookRemoteContext()
      return remote?.approved ? remote.approved(quote) : policy.approved
    },
    origin: () => getPlaybookRemoteContext()?.author ?? AGENT_ORIGIN,
    onChanged: (event: PlaybookChanged) => {
      if (!suppress.current) ctx.emit('hua/playbooks/changed', event)
    },
    onRun: (event: PlaybookRunEvent) => {
      if (!suppress.current) ctx.emit('hua/playbooks/run', event)
    },
    onCheckpoint: (event: PlaybookCheckpointEvent) => {
      if (!suppress.current) ctx.emit('hua/playbooks/checkpoint', event)
    },
  })

  ctx.provide('playbooks', service)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)

  const mountController = (streamOpts?: PlaybooksControllerStreamOptions) => {
    const fork = ctx.plugin(pluginCtx => {
      new PlaybooksController(pluginCtx, {
        service,
        ...(options.resolveContext ? { resolveContext: options.resolveContext } : {}),
        ...(streamOpts ?? options.stream ? { stream: streamOpts ?? options.stream } : {}),
      })
    })
    return fork
  }

  const controllerPlugin = await mountController()

  const makePeer = (principal: Principal = { kind: 'owner' }) => new Peer(ctx, { principal })
  const invoke = <T = unknown>(peer: PeerScope, method: string, args: Record<string, unknown> = {}) =>
    ctx.typertGateway.invoke({ namespace: 'playbooks', method, args, peer }) as Promise<T>
  const openWatch = (peer: PeerScope, request: PlaybookWatchRequest, signal: AbortSignal) =>
    ctx.typertGateway.stream({
      namespace: 'playbooks',
      method: 'watch',
      args: { request },
      peer,
      signal,
    }) as Promise<AsyncIterable<PlaybookWatchFrame>>

  const createScriptInScope = (scope: DocumentScope, title = '潮汐') => {
    const method = service.publish(scope, METHOD_DEF)
    const sourceDoc = documents.create(scope, { kind: 'text', title: '原文', content: '海上。', ...PERSON_ORIGIN })
    const created = service.create(scope, {
      title,
      methodId: method.id,
      source: { documentId: sourceDoc.id, version: 1 },
    })
    const work = service.update({ scriptId: created.id, expectedRevision: created.revision }, { kind: 'setEpisodeCount', count: 2, confirmed: false })
    return { method, sourceDoc, work }
  }

  const adoptEpisodeViaHost = async (workId: ScriptId, focus?: Position) => {
    const current = service.read(workId, focus)
    const step = stepOf(current)
    const quote = service.estimate(step)
    const started = service.run(step, quote.id, nextRequestId())
    await vi.waitFor(() => { expect(service.reconcile(started.id).state).toBe('awaiting_checkpoint') })
    return service.decide({ scriptId: current.id, expectedRevision: current.revision }, started.id, 'adopt')
  }

  return {
    ctx,
    service,
    documents,
    policy,
    applySpy,
    runSpy,
    execute,
    secretContent,
    suppress,
    controllerPlugin,
    mountController,
    makePeer,
    invoke,
    openWatch,
    createScriptInScope,
    adoptEpisodeViaHost,
  }
}

async function readNextFrame(iterator: AsyncIterator<PlaybookWatchFrame>): Promise<PlaybookWatchFrame> {
  const result = await iterator.next()
  if (result.done) throw new Error('Expected watch frame before stream closed')
  return result.value
}

// 与 dsh-api-gateway 客户端 RemoteNamespaceService.assertMethodAvailable 的保留名单一致：
// 远程方法名与命名空间服务的字段或原型成员重名时，Client 拒绝注册整个插件。
const REMOTE_NAMESPACE_RESERVED = new Set(['ctx', 'empty', 'invokeRemote', 'methods', 'name', 'namespace', 'assertMethodAvailable'])

it('远程方法名不与 Client 命名空间服务的保留成员冲突', async () => {
  const harness = await createHostHarness()
  const names = remoteMethods(harness.ctx.playbooksRemote).map(m => m.exportName ?? m.method)
  expect(names.length).toBeGreaterThan(0)
  expect(names.filter(name => REMOTE_NAMESPACE_RESERVED.has(name) || name in Service.prototype)).toEqual([])
})

it('适配全部 Remote 查询与命令，由 Host 解析作者、绑定作用域与审批，拒绝客户端伪造参数', async () => {
  const scopeA: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const approval = { granted: false }
  const harness = await createHostHarness({
    resolveContext: peer => (peer.principal.kind === 'owner'
      ? {
          scope: scopeA,
          canAccess: scope => scope.kind === scopeA.kind && scope.id === scopeA.id,
          approved: () => approval.granted,
        }
      : undefined),
  })
  const peer = harness.makePeer()

  expect(remoteMethods(harness.ctx.playbooksRemote).map(m => m.exportName ?? m.method).sort()).toEqual([
    'amend', 'cancel', 'copyMethod', 'create', 'createFromText', 'decide', 'deleteMethod', 'estimate', 'estimateAutoWrite',
    'exportWork', 'handoff', 'history', 'list', 'listMethods', 'listModels', 'method', 'previewMethodImport', 'previewReopen', 'publish',
    'read', 'reconcile', 'removeScript', 'renameMethod', 'reopen', 'run', 'setDefaultMethod', 'startAutoWrite', 'stopAutoWrite',
    'update', 'watch', 'watchWriting',
  ])

  // 客户端尝试伪造 author/origin/approved 时被 Gateway 参数校验直接拒绝。
  await expect(harness.invoke(peer, 'publish', {
    scope: null,
    definition: METHOD_DEF,
    author: 'agent',
  })).rejects.toMatchObject({ code: 'gateway/arguments-invalid' })

  // 传 null / 省略 scope 时，Host 自动解析到该 Peer 绑定的作用域 scopeA。
  const published = await harness.invoke<ReturnType<Playbooks['publish']>>(peer, 'publish', {
    scope: null,
    definition: METHOD_DEF,
  })
  expect(published.scope).toEqual(scopeA)
  expect((await harness.invoke<ReturnType<Playbooks['listMethods']>>(peer, 'listMethods', {})).items.map(m => m.id))
    .toEqual([published.id])
  expect(await harness.invoke(peer, 'method', { id: published.id })).toEqual(published)

  const sourceDoc = harness.documents.create(scopeA, { kind: 'text', title: '原文', content: '海风。', ...PERSON_ORIGIN })
  const empty = await harness.invoke<ScriptView>(peer, 'create', {
    scope: null,
    input: {
      title: '夜航',
      methodId: published.id,
      source: { documentId: sourceDoc.id, version: 1 },
    },
  })
  expect(empty.episodes).toEqual([])
  const created = await harness.invoke<ScriptView>(peer, 'update', {
    edit: { scriptId: empty.id, expectedRevision: empty.revision }, change: { kind: 'setEpisodeCount', count: 2, confirmed: false },
  })
  expect(created.scope).toEqual(scopeA)
  expect((await harness.invoke<ReturnType<Playbooks['list']>>(peer, 'list', {})).items.map(s => s.id))
    .toEqual([created.id])

  const input = { title: '新作', methodId: published.id, text: '海浪', requestId: nextRequestId() }
  const pasted = await harness.invoke<ScriptView>(peer, 'createFromText', { scope: null, input })
  expect(harness.documents.read(pasted.source.documentId)).toMatchObject({ author: 'person', content: '海浪' })
  const edit = { scriptId: pasted.id, expectedRevision: 1 }
  await expect(harness.invoke(peer, 'update', { edit, change: { kind: 'rename', title: '港口' } }))
    .resolves.toMatchObject({ title: '港口', revision: 2 })
  await harness.invoke(peer, 'removeScript', { edit: { ...edit, expectedRevision: 2 } })
  await expect(harness.invoke(peer, 'read', { id: pasted.id })).rejects.toMatchObject({ code: 'HUA_PLY_NOT_FOUND' })

  const stage = vi.fn(async ({ data }: { data: Uint8Array }) => ({
    project: async () => [{ type: 'text', text: 'Document 港口.md\n' + new TextDecoder().decode(data).slice(0, 4) }],
  }))
  harness.ctx.provide('attachments', { promptMedia: { maxBytes: 128, stage } })
  const change = { kind: 'addMaterial', title: '渡口', fileName: '港口.md', text: '灯塔在岸边' }
  const attachmentWork = await harness.invoke<ScriptView>(peer, 'createFromText', { scope: null, input: { ...input, requestId: nextRequestId() } })
  const materialEdit = { scriptId: attachmentWork.id, expectedRevision: attachmentWork.revision }
  await expect(harness.invoke(peer, 'update', { edit: materialEdit, change })).rejects.toMatchObject({ code: 'HUA_PLY_UNREADABLE_ATTACHMENT' })
  const attached = await harness.invoke<ScriptView>(peer, 'update', {
    edit: materialEdit, change: { ...change, text: '蓝灯' },
  })
  expect(stage).toHaveBeenCalledWith(expect.objectContaining({ mediaType: 'text/markdown', name: '港口.md' }))
  expect(harness.documents.read(attached.supplements![0]!.documentId)).toMatchObject({ content: '蓝灯', author: 'person' })

  const readBack = await harness.invoke<ScriptView>(peer, 'read', { id: created.id })
  const step = stepOf(readBack)
  const quote = await harness.invoke<Quote>(peer, 'estimate', { step })

  // Host 审批未通过时拒绝派发，链执行器零调用。
  await expect(harness.invoke(peer, 'run', {
    step,
    quoteId: quote.id,
    requestId: nextRequestId(),
  })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })
  expect(harness.execute).not.toHaveBeenCalled()

  // Host 审批通过后执行，并测试 cancel（在途运行取消）与重新派发采纳。
  approval.granted = true
  const holdRun = Promise.withResolvers<ChainCompletion>()
  harness.execute.mockImplementationOnce(() => holdRun.promise)
  const cancelledRun = await harness.invoke<RunView>(peer, 'run', {
    step,
    quoteId: quote.id,
    requestId: nextRequestId(),
  })
  const cancelled = await harness.invoke<RunView>(peer, 'cancel', { runId: cancelledRun.id })
  expect(cancelled.state).toBe('cancelled')
  holdRun.resolve({
    status: 'cancelled',
    usage: COST,
    diagnostics: [],
  })

  const started = await harness.invoke<RunView>(peer, 'run', {
    step,
    quoteId: quote.id,
    requestId: nextRequestId(),
  })
  await vi.waitFor(async () => {
    const view = await harness.invoke<RunView>(peer, 'reconcile', { runId: started.id })
    expect(view.state).toBe('awaiting_checkpoint')
  })

  // 客户端尝试在 decide 中传入 origin 被拒；正常调用由 Host 解析为 person（而非默认 agent）。
  await expect(harness.invoke(peer, 'decide', {
    edit: { scriptId: created.id, expectedRevision: created.revision },
    runId: started.id,
    action: 'adopt',
    origin: AGENT_ORIGIN,
  })).rejects.toMatchObject({ code: 'gateway/arguments-invalid' })

  const adopted = await harness.invoke<ScriptView>(peer, 'decide', {
    edit: { scriptId: created.id, expectedRevision: created.revision },
    runId: started.id,
    action: 'adopt',
  })
  expect(adopted.revision).toBe(3)
  expect(harness.applySpy).toHaveBeenCalledWith(started.id, started.chainRunId, PERSON_ORIGIN)

  const delivered = await harness.invoke<ReturnType<Playbooks['handoff']>>(peer, 'handoff', {
    id: created.id,
    episode: 1,
  })
  harness.documents.save(delivered.documentId, '手改稿', { expectedVersion: delivered.version, author: 'person' })
  const amended = await harness.invoke<ScriptView>(peer, 'amend', {
    step: stepOf(adopted),
    draft: { documentId: delivered.documentId, version: delivered.version + 1 },
  })
  expect(amended.revision).toBe(4)
  const history = await harness.invoke<ReturnType<Playbooks['history']>>(peer, 'history', { id: created.id })
  expect(history.groups).toMatchObject([{
    position: amended.focus, documentId: delivered.documentId,
    records: [{ kind: 'amend', version: 2 }, { kind: 'adopt', version: 1 }],
  }])

  // 验证跨进程错误编码只透传 code 和 details，不泄露原始 cause/路径。
  harness.documents.save(delivered.documentId, '再次手改稿', { expectedVersion: delivered.version + 1, author: 'person' })
  const conflictErr = await harness.invoke(peer, 'amend', {
    step: { ...stepOf(adopted), expectedRevision: 2 },
    draft: { documentId: delivered.documentId, version: delivered.version + 2 },
  }).catch((error: unknown) => error)
  const wireErr = harness.ctx.typertGateway.wireStream.failure(conflictErr)
  expect(wireErr).toMatchObject({
    code: 'HUA_PLY_REVISION_CONFLICT',
    message: 'HUA_PLY_REVISION_CONFLICT',
    details: { scriptId: created.id, revision: 4 },
  })

  // 非 PlaybookError 内部异常经过 Controller 后不泄露路径、提示词或堆栈。
  vi.spyOn(harness.service, 'list').mockImplementationOnce(() => {
    throw new Error('/private/home/secret.db sqlite busy')
  })
  const internalErr = await harness.invoke(peer, 'list', {}).catch((error: unknown) => error)
  const sanitizedWire = harness.ctx.typertGateway.wireStream.failure(internalErr)
  expect(sanitizedWire).toEqual({
    code: 'HUA_PLY_STORAGE_FAILED',
    message: 'HUA_PLY_STORAGE_FAILED',
    details: {},
  })
  expect(JSON.stringify(sanitizedWire)).not.toContain('secret.db')

  await harness.controllerPlugin.dispose()
  await expect(harness.invoke(peer, 'list', {})).rejects.toMatchObject({
    code: 'gateway/invocation-unavailable',
  })
})

it('拦截越权访问、同 ID 跨类型作用域、非授权 Peer，且订阅流严格按域隔离并在撤权后立即关闭', async () => {
  const sharedId = newCanvasId()
  const scopeA: DocumentScope = { kind: 'canvas', id: sharedId }
  const scopeB: DocumentScope = { kind: 'project', id: brandString<ProjectId>(sharedId) }
  let allowA = true

  const peerScopeMap = new WeakMap<PeerScope, DocumentScope>()
  const harness = await createHostHarness({
    resolveContext: peer => {
      const bound = peerScopeMap.get(peer)
      if (!bound) return undefined
      return {
        scope: bound,
        canAccess: scope => {
          if (bound.kind === scopeA.kind && bound.id === scopeA.id) {
            return allowA && scope.kind === scopeA.kind && scope.id === scopeA.id
          }
          return scope.kind === bound.kind && scope.id === bound.id
        },
        approved: () => true,
      }
    },
  })

  const peerA = harness.makePeer()
  const peerB = harness.makePeer()
  const unboundPeer = harness.makePeer()
  peerScopeMap.set(peerA, scopeA)
  peerScopeMap.set(peerB, scopeB)

  const inA = harness.createScriptInScope(scopeA, '画布作品')
  const inB = harness.createScriptInScope(scopeB, '项目作品')
  await expect(harness.invoke(peerA, 'read', { id: inA.work.id })).resolves.toMatchObject({ id: inA.work.id })
  const stepB = stepOf(inB.work)
  const quoteB = harness.service.estimate(stepB)
  const runB = harness.service.run(stepB, quoteB.id, nextRequestId())
  await vi.waitFor(() => { expect(harness.service.reconcile(runB.id).state).toBe('awaiting_checkpoint') })

  // 未授权 Peer 与跨作用域调用全部统一返回 HUA_PLY_NOT_FOUND，且不修改 scopeB 状态。
  for (const call of [
    () => harness.invoke(unboundPeer, 'list', { scope: scopeA }),
    () => harness.invoke(peerA, 'listMethods', { scope: scopeB }),
    () => harness.invoke(peerA, 'list', { scope: scopeB }),
    () => harness.invoke(peerA, 'publish', { scope: scopeB, definition: METHOD_DEF }),
    () => harness.invoke(peerA, 'create', {
      scope: scopeB,
      input: {
        title: '越权作品',
        methodId: inB.method.id,
        source: { documentId: inB.sourceDoc.id, version: 1 },
        },
    }),
    () => harness.invoke(peerA, 'method', { id: inB.method.id }),
    () => harness.invoke(peerA, 'read', { id: inB.work.id }),
    () => harness.invoke(peerA, 'history', { id: inB.work.id }),
    () => harness.invoke(peerA, 'estimate', { step: stepB }),
    () => harness.invoke(peerA, 'run', { step: stepB, quoteId: quoteB.id, requestId: nextRequestId() }),
    () => harness.invoke(peerA, 'cancel', { runId: runB.id }),
    () => harness.invoke(peerA, 'reconcile', { runId: runB.id }),
    () => harness.invoke(peerA, 'decide', {
      edit: { scriptId: inB.work.id, expectedRevision: inB.work.revision },
      runId: runB.id,
      action: 'reject',
    }),
    () => harness.invoke(peerA, 'amend', {
      step: stepB,
      draft: { documentId: inB.sourceDoc.id, version: 1 },
    }),
    () => harness.invoke(peerA, 'exportWork', { id: inB.work.id, options: { format: 'md', range: 'all' } }),
    () => harness.invoke(peerA, 'handoff', { id: inB.work.id, episode: 1 }),
  ]) {
    await expect(call()).rejects.toMatchObject({ code: 'HUA_PLY_NOT_FOUND' })
  }
  expect(harness.service.reconcile(runB.id).state).toBe('awaiting_checkpoint')

  // 订阅越权：访问其他作用域或跨作用域 scriptId 立即拒绝。
  const badAbort = new AbortController()
  await expect(harness.openWatch(peerA, { scope: scopeB }, badAbort.signal))
    .rejects.toMatchObject({ code: 'HUA_PLY_NOT_FOUND' })
  await expect(harness.openWatch(peerA, { scope: scopeA, scriptId: inB.work.id }, badAbort.signal))
    .rejects.toMatchObject({ code: 'HUA_PLY_NOT_FOUND' })

  // Peer A 订阅 scopeA：scopeB 的 run/changed/checkpoint 事件绝不泄露到 Peer A。
  const watchAbort = new AbortController()
  const streamA = await harness.openWatch(peerA, { scope: scopeA }, watchAbort.signal)
  const iteratorA = streamA[Symbol.asyncIterator]()
  const initial = await readNextFrame(iteratorA)
  expect(initial).toMatchObject({ kind: 'reset', reason: 'initial', scope: scopeA })

  // 在 scopeB 中采纳一集（产生 changed、run、checkpoint），随后在 scopeA 中发布方法。
  harness.service.decide({ scriptId: inB.work.id, expectedRevision: inB.work.revision }, runB.id, 'adopt')
  const methodA2 = harness.service.publish(scopeA, { ...METHOD_DEF, name: '新方法A' })

  const nextForA = await readNextFrame(iteratorA)
  expect(nextForA.kind).toBe('changed')
  if (nextForA.kind === 'changed') {
    expect(nextForA.event.scope).toEqual(scopeA)
    expect(nextForA.event.methodId).toBe(methodA2.id)
  }
  expect(JSON.stringify(nextForA)).not.toContain(harness.secretContent)

  // 中途撤权后，后续事件不再投递且流干净关闭。
  allowA = false
  harness.service.publish(scopeA, { ...METHOD_DEF, name: '撤权后不可见方法' })
  await expect(iteratorA.next()).resolves.toEqual({ done: true, value: undefined })
  watchAbort.abort()
})

it('断线重订在缓冲窗内无缝回放遗漏事件，超窗和 Host 重启触发 reset 并按修订补读', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const harness = await createHostHarness({
    stream: { maxBufferedEvents: 4, pageSize: 2, coalesceMs: 5 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '重连作品')

  // 1. 首次订阅建立基线，随后断开。
  const abort1 = new AbortController()
  const stream1 = await harness.openWatch(peer, { scope, scriptId: work.id }, abort1.signal)
  const iter1 = stream1[Symbol.asyncIterator]()
  const baseline = await readNextFrame(iter1)
  expect(baseline).toMatchObject({
    kind: 'reset',
    reason: 'initial',
    staleScripts: [{ scriptId: work.id, revision: 2 }],
  })
  abort1.abort()
  await expect(iter1.next()).rejects.toMatchObject({ code: 'gateway/cancelled' })

  // 2. 离线期间发生 2 条事件（仍在缓冲窗 4 内）：发起运行并取消（queued, running, cancelled -> 3 条）。
  const step1 = stepOf(harness.service.read(work.id))
  const quote1 = harness.service.estimate(step1)
  const cancelledRun = harness.service.run(step1, quote1.id, nextRequestId())
  harness.service.cancel(cancelledRun.id)

  // 3. 携上次游标与代际重订：无需 reset，按序回放全部 3 条运行事件，无重复。
  const abort2 = new AbortController()
  const stream2 = await harness.openWatch(peer, {
    scope,
    scriptId: work.id,
    sinceSequence: baseline.sequence,
    epoch: baseline.epoch,
    replayFloor: baseline.kind === 'reset' ? baseline.replayFloor : 0,
    knownRevisions: [{ scriptId: work.id, revision: 2 }],
  }, abort2.signal)
  const iter2 = stream2[Symbol.asyncIterator]()
  const replayed: PlaybookWatchFrame[] = [
    await readNextFrame(iter2),
    await readNextFrame(iter2),
    await readNextFrame(iter2),
  ]
  expect(replayed.map(frame => (frame.kind === 'run' ? frame.event.state : frame.kind)))
    .toEqual(['queued', 'running', 'cancelled'])
  expect(replayed.map(frame => frame.sequence)).toEqual([
    baseline.sequence + 1,
    baseline.sequence + 2,
    baseline.sequence + 3,
  ])
  const lastReplayed = replayed.at(-1)!
  abort2.abort()
  await expect(iter2.next()).rejects.toMatchObject({ code: 'gateway/cancelled' })

  // 4. 再次离线期间发生大量事件导致缓冲淘汰（采纳第 1 集产生 > 4 条事件，revision 1 -> 2）。
  const afterAdopt1 = await harness.adoptEpisodeViaHost(work.id)
  expect(afterAdopt1.revision).toBe(3)

  // 5. 携过期游标重订：Host 发出 cursor_expired reset，携带最新 revision=2，不推正文。
  const abort3 = new AbortController()
  const stream3 = await harness.openWatch(peer, {
    scope,
    scriptId: work.id,
    sinceSequence: lastReplayed.sequence,
    epoch: lastReplayed.epoch,
    knownRevisions: [{ scriptId: work.id, revision: 2 }],
  }, abort3.signal)
  const iter3 = stream3[Symbol.asyncIterator]()
  const expiredReset = await readNextFrame(iter3)
  expect(expiredReset).toMatchObject({
    kind: 'reset',
    reason: 'cursor_expired',
    staleScripts: [{ scriptId: work.id, revision: 3 }],
  })
  expect(JSON.stringify(expiredReset)).not.toContain(harness.secretContent)
  abort3.abort()
  await expect(iter3.next()).rejects.toMatchObject({ code: 'gateway/cancelled' })

  // 6. 模拟 Host 重启（卸载旧控制器并挂载新控制器，epoch 变化），同时采纳第 2 集（revision -> 3）。
  await harness.controllerPlugin.dispose()
  await harness.mountController({ maxBufferedEvents: 4, pageSize: 2, coalesceMs: 5 })
  const afterAdopt2 = await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 2 })
  expect(afterAdopt2.revision).toBe(4)

  const abort4 = new AbortController()
  const stream4 = await harness.openWatch(peer, {
    scope,
    scriptId: work.id,
    sinceSequence: expiredReset.sequence,
    epoch: expiredReset.epoch,
    knownRevisions: [{ scriptId: work.id, revision: 3 }],
  }, abort4.signal)
  const iter4 = stream4[Symbol.asyncIterator]()
  const restartedReset = await readNextFrame(iter4)
  expect(restartedReset).toMatchObject({
    kind: 'reset',
    reason: 'epoch_changed',
    staleScripts: [{ scriptId: work.id, revision: 4 }],
  })
  expect(restartedReset.epoch).not.toBe(expiredReset.epoch)
  abort4.abort()
})

it('遗漏事件后按修订补读收敛到最新视图，且乱序旧响应不会覆盖新选择或新修订', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const suppress = { current: false }
  const harness = await createHostHarness({
    suppressEvents: suppress,
    stream: { maxBufferedEvents: 16, coalesceMs: 5 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '补读作品')

  const seenViews: ScriptView[] = []
  const seenFrames: PlaybookWatchFrame[] = []
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    transport: {
      read: (id, focus) => harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) }),
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: view => { seenViews.push(view) },
    onFrame: frame => { seenFrames.push(frame) },
  })
  onTestFinished(() => { sync.dispose() })

  const initial = await sync.start()
  expect(initial.revision).toBe(2)
  await vi.waitFor(() => { expect(seenFrames.some(f => f.kind === 'reset' && f.reason === 'initial')).toBe(true) })

  // 模拟静默遗漏事件：Host 上推进到 revision 2 和 revision 3，期间事件未送达控制器。
  suppress.current = true
  await harness.adoptEpisodeViaHost(work.id)
  await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 2 })
  suppress.current = false

  // 客户端重连时仍持有 revision=1 和旧游标 -> Host 检出 revision_mismatch，触发按修订补读到 revision 3。
  await sync.reconnect()
  await vi.waitFor(() => { expect(sync.view?.revision).toBe(4) })
  await vi.waitFor(() => { expect(seenFrames.some(f => f.kind === 'reset' && f.reason === 'revision_mismatch')).toBe(true) })
  expect(seenViews.at(-1)?.progress).toEqual({ completed: 2, total: 2 })

  // 验证乱序旧响应不会覆盖新选择与新修订。
  const slowEpisode1 = Promise.withResolvers<ScriptView>()
  const fastEpisode2 = Promise.withResolvers<ScriptView>()
  const guardedViews: ScriptView[] = []
  let readCall = 0
  const guarded = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    focus: { stageId, stepId, episode: 1 },
    transport: {
      read: (_id, focus) => {
        readCall++
        if (readCall === 1) return Promise.resolve(harness.service.read(work.id, focus))
        if (focus?.episode === 1) return slowEpisode1.promise
        return fastEpisode2.promise
      },
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: view => { guardedViews.push(view) },
  })
  onTestFinished(() => { guarded.dispose() })

  await guarded.start()
  expect(guarded.view?.focus.episode).toBe(1)

  const staleSelect = guarded.select({ focus: { stageId, stepId, episode: 1 } })
  const freshSelect = guarded.select({ focus: { stageId, stepId, episode: 2 } })
  const ep2View = harness.service.read(work.id, { stageId, stepId, episode: 2 })
  const ep1StaleView = { ...harness.service.read(work.id, { stageId, stepId, episode: 1 }), revision: 2 }
  fastEpisode2.resolve(ep2View)
  await freshSelect
  slowEpisode1.resolve(ep1StaleView)
  await staleSelect

  expect(guarded.view?.focus.episode).toBe(2)
  expect(guarded.view?.revision).toBe(4)
  expect(guardedViews.at(-1)?.focus.episode).toBe(2)
})

it('在线修订跳跃按修订补读，控制器卸载时关闭活动订阅并在重连后自动恢复', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const suppress = { current: false }
  const harness = await createHostHarness({
    suppressEvents: suppress,
    stream: { maxBufferedEvents: 16, coalesceMs: 5 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '自动重连作品')

  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    reconnectDelayMs: 25,
    transport: {
      read: (id, focus) => harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) }),
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: () => {},
  })
  onTestFinished(() => { sync.dispose() })

  await sync.start()
  expect(sync.view?.revision).toBe(2)

  // 跳过 revision 2 的通知，仅发出 revision 3 的提交事件，验证在线跳跃触发按修订补读。
  suppress.current = true
  await harness.adoptEpisodeViaHost(work.id)
  suppress.current = false
  await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 2 })
  await vi.waitFor(() => { expect(sync.view?.revision).toBe(4) })

  // 卸载控制器会干净结束所有活动订阅流；新控制器就绪后 auto-reconnect 接管并同步新修订。
  const probeAbort = new AbortController()
  const probeStream = await harness.openWatch(peer, { scope, scriptId: work.id }, probeAbort.signal)
  const probeIter = probeStream[Symbol.asyncIterator]()
  await readNextFrame(probeIter)
  const pendingDone = probeIter.next()

  await harness.controllerPlugin.dispose()
  await expect(pendingDone).resolves.toEqual({ done: true, value: undefined })

  const delivered = harness.service.handoff(work.id, 1)
  harness.documents.save(delivered.documentId, '重启期间手改', { expectedVersion: delivered.version, author: 'person' })
  harness.service.amend(
    { scriptId: work.id, expectedRevision: 4, stageId, stepId, episode: 1 },
    { documentId: delivered.documentId, version: delivered.version + 1 },
  )
  await harness.mountController({ maxBufferedEvents: 16, coalesceMs: 5 })

  await vi.waitFor(() => { expect(sync.view?.revision).toBe(5) })
  probeAbort.abort()
})

it('撤权或卸载控制器时丢弃队列中未交付帧并在交付前复核权限', async () => {
  const scopeA: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  let allowA = true
  const harness = await createHostHarness({
    stream: { coalesceMs: 1 },
    resolveContext: peer => (peer.principal.kind === 'owner'
      ? {
          scope: scopeA,
          canAccess: scope => allowA && scope.kind === scopeA.kind && scope.id === scopeA.id,
          approved: () => true,
        }
      : undefined),
  })
  const peer = harness.makePeer()

  // 场景 1：队列中已有两条 changed，取走第一条后撤权并再发事件，不得交付第二条。
  const abort1 = new AbortController()
  const stream1 = await harness.openWatch(peer, { scope: scopeA }, abort1.signal)
  const iter1 = stream1[Symbol.asyncIterator]()
  expect((await readNextFrame(iter1)).kind).toBe('reset')

  const m1 = harness.service.publish(scopeA, { ...METHOD_DEF, name: '队列帧1' })
  const m2 = harness.service.publish(scopeA, { ...METHOD_DEF, name: '队列帧2' })
  // 等待合并窗结束，确保两条 changed 均已进入订阅队列。
  await new Promise(resolve => { setTimeout(resolve, 25) })
  const first = await readNextFrame(iter1)
  expect(first.kind).toBe('changed')
  if (first.kind === 'changed') expect(first.event.methodId).toBe(m1.id)

  allowA = false
  harness.service.publish(scopeA, { ...METHOD_DEF, name: '撤权触发关闭' })
  await expect(iter1.next()).resolves.toEqual({ done: true, value: undefined })
  abort1.abort()

  // 场景 2：撤权后无新事件触发，仅在 yield 前复核权限也必须丢弃未交付帧并干净关闭。
  allowA = true
  const abort2 = new AbortController()
  const stream2 = await harness.openWatch(peer, { scope: scopeA }, abort2.signal)
  const iter2 = stream2[Symbol.asyncIterator]()
  expect((await readNextFrame(iter2)).kind).toBe('reset')

  const m3 = harness.service.publish(scopeA, { ...METHOD_DEF, name: '静默撤权帧1' })
  harness.service.publish(scopeA, { ...METHOD_DEF, name: '静默撤权帧2' })
  await new Promise(resolve => { setTimeout(resolve, 25) })
  const delivered3 = await readNextFrame(iter2)
  expect(delivered3.kind).toBe('changed')
  if (delivered3.kind === 'changed') expect(delivered3.event.methodId).toBe(m3.id)

  allowA = false
  await expect(iter2.next()).resolves.toEqual({ done: true, value: undefined })
  abort2.abort()

  // 场景 3：控制器卸载时同样丢弃队列中未交付帧。
  allowA = true
  const abort3 = new AbortController()
  const stream3 = await harness.openWatch(peer, { scope: scopeA }, abort3.signal)
  const iter3 = stream3[Symbol.asyncIterator]()
  expect((await readNextFrame(iter3)).kind).toBe('reset')

  const m4 = harness.service.publish(scopeA, { ...METHOD_DEF, name: '卸载前帧1' })
  harness.service.publish(scopeA, { ...METHOD_DEF, name: '卸载前帧2' })
  await new Promise(resolve => { setTimeout(resolve, 25) })
  const delivered4 = await readNextFrame(iter3)
  expect(delivered4.kind).toBe('changed')
  if (delivered4.kind === 'changed') expect(delivered4.event.methodId).toBe(m4.id)
  expect(m2.id).not.toBe(m1.id)

  await harness.controllerPlugin.dispose()
  await expect(iter3.next()).resolves.toEqual({ done: true, value: undefined })
  abort3.abort()
})

it('同一作品切换分集后保持订阅并按新焦点补读，切换作品则重订', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const harness = await createHostHarness({ stream: { coalesceMs: 5 } })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '切集作品')
  const { work: otherWork } = harness.createScriptInScope(scope, '另一部作品')

  let watchOpenCount = 0
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    focus: { stageId, stepId, episode: 1 },
    transport: {
      read: (id, focus) => harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) }),
      watch: (request, signal) => {
        watchOpenCount++
        return harness.openWatch(peer, request, signal)
      },
    },
    onView: () => {},
  })
  onTestFinished(() => { sync.dispose() })

  await sync.start()
  expect(watchOpenCount).toBe(1)
  expect(sync.view?.focus.episode).toBe(1)
  expect(sync.view?.revision).toBe(2)

  // 同一作品切换焦点到第 2 集：不重建订阅，且订阅保持活跃。
  const ep2Selected = await sync.select({ focus: { stageId, stepId, episode: 2 } })
  expect(ep2Selected?.focus.episode).toBe(2)
  expect(watchOpenCount).toBe(1)

  // Host 采纳第 1 集（revision 1 -> 2），客户端仍收到失效通知并按第 2 集焦点补读。
  const adopted = await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 1 })
  expect(adopted.revision).toBe(3)
  await vi.waitFor(() => { expect(sync.view?.revision).toBe(3) })
  expect(sync.view?.focus.episode).toBe(2)
  expect(sync.view?.progress).toEqual({ completed: 1, total: 2 })

  // 切换到另一部作品会重订新作品，并收到新作品的后续修订更新。
  const switched = await sync.select({ scriptId: otherWork.id, focus: { stageId, stepId, episode: 1 } })
  expect(switched?.id).toBe(otherWork.id)
  expect(watchOpenCount).toBe(2)

  await harness.adoptEpisodeViaHost(otherWork.id, { stageId, stepId, episode: 1 })
  await vi.waitFor(() => { expect(sync.view?.id).toBe(otherWork.id); expect(sync.view?.revision).toBe(3) })
})

it('漏掉同修订运行变化后重连主动回查当前作品，并阻止重连前旧响应覆盖', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const suppress = { current: false }
  const harness = await createHostHarness({
    suppressEvents: suppress,
    stream: { coalesceMs: 5 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '同修订运行作品')

  const staleReadGate = Promise.withResolvers<ScriptView>()
  let interceptNextRead = false
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    transport: {
      read: (id, focus) => {
        if (interceptNextRead) {
          interceptNextRead = false
          return staleReadGate.promise
        }
        return harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) })
      },
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: () => {},
  })
  onTestFinished(() => { sync.dispose() })

  const initial = await sync.start()
  expect(initial.revision).toBe(2)
  expect(initial.activeRun).toBeNull()

  // 屏蔽运行通知，在 Host 启动单步并核对到 awaiting_checkpoint（作品修订仍为 1）。
  suppress.current = true
  const step = stepOf(harness.service.read(work.id))
  const quote = harness.service.estimate(step)
  const started = harness.service.run(step, quote.id, nextRequestId())
  await vi.waitFor(() => { expect(harness.service.reconcile(started.id).state).toBe('awaiting_checkpoint') })
  suppress.current = false
  expect(harness.service.read(work.id).revision).toBe(2)
  expect(sync.view?.activeRun).toBeNull()

  // 在重连前发起一个慢读（模拟旧响应），随后重连主动回查并先完成。
  interceptNextRead = true
  const staleRefresh = sync.refresh()
  await sync.reconnect()
  expect(sync.view?.revision).toBe(2)
  expect(sync.view?.activeRun?.id).toBe(started.id)
  expect(sync.view?.activeRun?.state).toBe('awaiting_checkpoint')

  // 重连前的旧响应晚到时不得把 activeRun 覆盖回 null。
  staleReadGate.resolve(initial)
  await staleRefresh
  expect(sync.view?.activeRun?.id).toBe(started.id)
  expect(sync.view?.activeRun?.state).toBe('awaiting_checkpoint')
})

it('补读失败后停止立即重试，待显式刷新或重连时恢复最新修订', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const suppress = { current: false }
  const harness = await createHostHarness({
    suppressEvents: suppress,
    stream: { coalesceMs: 5 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '补读失败作品')

  let failReads = false
  let failedAttempts = 0
  const seenErrors: unknown[] = []
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    transport: {
      read: (id, focus) => {
        if (failReads) {
          failedAttempts++
          return Promise.reject(new Error(`transient read failure #${failedAttempts}`))
        }
        return harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) })
      },
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: () => {},
    onError: error => { seenErrors.push(error) },
  })
  onTestFinished(() => { sync.dispose() })

  await sync.start()
  expect(sync.view?.revision).toBe(2)

  // 推进 Host 到 revision 2，再送达 revision 2 的 changed 帧并让 read 持续失败。
  suppress.current = true
  const adopted = await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 1 })
  expect(adopted.revision).toBe(3)
  suppress.current = false

  failReads = true
  harness.ctx.emit('hua/playbooks/changed', {
    scope,
    methodId: adopted.methodId,
    scriptId: work.id,
    revision: 3,
    position: { stageId, stepId, episode: 1 },
  })

  await vi.waitFor(() => { expect(seenErrors.length).toBeGreaterThanOrEqual(1) })
  // 等待一段时间，确认不会在 finally 中无限立即重试。
  await new Promise(resolve => { setTimeout(resolve, 60) })
  expect(failedAttempts).toBe(1)
  expect(seenErrors).toHaveLength(1)
  expect(sync.view?.revision).toBe(2)

  // 传输恢复后，显式 refresh 立即补读到 revision 2。
  failReads = false
  const recovered = await sync.refresh()
  expect(recovered?.revision).toBe(3)
  expect(sync.view?.revision).toBe(3)
})

it('合并等待期间撤权且消费者暂停拉取时同步停止事件流，不阻塞事件循环且后续拉取直接 done 无残帧', async () => {
  const scopeA: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  let allowA = true
  let accessChecksAfterRevoke = 0
  const harness = await createHostHarness({
    stream: { coalesceMs: 10 },
    resolveContext: peer => (peer.principal.kind === 'owner'
      ? {
          scope: scopeA,
          canAccess: scope => {
            if (!allowA) accessChecksAfterRevoke++
            return allowA && scope.kind === scopeA.kind && scope.id === scopeA.id
          },
          approved: () => true,
        }
      : undefined),
  })
  const peer = harness.makePeer()

  const abort = new AbortController()
  const stream = await harness.openWatch(peer, { scope: scopeA }, abort.signal)
  const iter = stream[Symbol.asyncIterator]()
  const initial = await readNextFrame(iter)
  expect(initial).toMatchObject({ kind: 'reset', reason: 'initial', scope: scopeA })

  // 暂停消费（不挂起下一次 next()），等初次读取彻底结束。
  await new Promise<void>(resolve => { setTimeout(resolve, 30) })

  // 有权限时发一条 changed 进入 10ms 合并等待，随即撤权且不再发事件。
  harness.service.publish(scopeA, { ...METHOD_DEF, name: '合并窗口期间事件' })
  allowA = false

  // 验证 100ms 定时器能按期执行（未被无限微任务循环阻塞），且无需消费者拉取就已停止调度。
  let timerFired = false
  await new Promise<void>(resolve => {
    setTimeout(() => {
      timerFired = true
      resolve()
    }, 100)
  })
  expect(timerFired).toBe(true)
  expect(accessChecksAfterRevoke).toBeGreaterThanOrEqual(1)
  expect(accessChecksAfterRevoke).toBeLessThan(10)

  // 随后消费者再次拉取，应直接 done 且无任何残留帧。
  await expect(iter.next()).resolves.toEqual({ done: true, value: undefined })
  abort.abort()
})

it('启用自动重订时对可恢复的建连失败执行退避重试，遇不可恢复的撤权错误停止重试', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const harness = await createHostHarness({ stream: { coalesceMs: 5 } })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '退避重连作品')

  let watchAttempts = 0
  let failReconnectCount = 2
  const seenErrors: unknown[] = []
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    reconnectDelayMs: 15,
    reconnectMaxDelayMs: 40,
    transport: {
      read: (id, focus) => harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) }),
      watch: (request, signal) => {
        watchAttempts++
        if (watchAttempts > 1 && failReconnectCount > 0) {
          failReconnectCount--
          return Promise.reject(new Error(`offline reconnect failure #${watchAttempts}`))
        }
        return harness.openWatch(peer, request, signal)
      },
    },
    onView: () => {},
    onError: error => { seenErrors.push(error) },
  })
  onTestFinished(() => { sync.dispose() })

  await sync.start()
  expect(sync.view?.revision).toBe(2)

  // 卸载控制器断开旧流，离线期间推进到 revision 2，再重新挂载控制器。
  await harness.controllerPlugin.dispose()
  const adopted = await harness.adoptEpisodeViaHost(work.id, { stageId, stepId, episode: 1 })
  expect(adopted.revision).toBe(3)
  await harness.mountController({ coalesceMs: 5 })

  // 前两次自动重订失败后继续按退避重试，第三次建连成功并自动补读到 revision 2。
  await vi.waitFor(() => { expect(sync.view?.revision).toBe(3) })
  expect(watchAttempts).toBe(4)
  expect(seenErrors).toHaveLength(2)

  // 若后续遭遇不可恢复的撤权错误（HUA_PLY_NOT_FOUND），仅报错一次并停止继续重试。
  const revokedErrors: unknown[] = []
  let revokedWatchAttempts = 0
  let allowRevoked = true
  const revokedHarness = await createHostHarness({
    stream: { coalesceMs: 5 },
    resolveContext: p => (p.principal.kind === 'owner'
      ? {
          scope,
          canAccess: s => allowRevoked && s.kind === scope.kind && s.id === scope.id,
          approved: () => true,
        }
      : undefined),
  })
  const revokedPeer = revokedHarness.makePeer()
  const { work: revokedWork } = revokedHarness.createScriptInScope(scope, '撤权止停作品')
  const revokedSync = new PlaybookScriptSync({
    scope,
    scriptId: revokedWork.id,
    reconnectDelayMs: 15,
    reconnectMaxDelayMs: 40,
    transport: {
      read: (id, focus) => revokedHarness.invoke<ScriptView>(revokedPeer, 'read', { id, ...(focus ? { focus } : {}) }),
      watch: (request, signal) => {
        revokedWatchAttempts++
        return revokedHarness.openWatch(revokedPeer, request, signal)
      },
    },
    onView: () => {},
    onError: error => { revokedErrors.push(error) },
  })
  onTestFinished(() => { revokedSync.dispose() })

  await revokedSync.start()
  expect(revokedWatchAttempts).toBe(1)

  allowRevoked = false
  revokedHarness.service.publish(scope, { ...METHOD_DEF, name: '触发撤权关闭' })
  await vi.waitFor(() => { expect(revokedErrors.length).toBe(1) })
  await new Promise<void>(resolve => { setTimeout(resolve, 90) })
  expect(revokedWatchAttempts).toBe(2)
  expect(revokedErrors).toHaveLength(1)
})

it('在线订阅超窗收到同修订 cursor_expired 时无需重连或手动刷新即可回查恢复待审状态', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const harness = await createHostHarness({
    stream: { maxBufferedEvents: 1, coalesceMs: 40 },
  })
  const peer = harness.makePeer()
  const { work } = harness.createScriptInScope(scope, '在线超窗作品')

  let readCount = 0
  const seenFrames: PlaybookWatchFrame[] = []
  const sync = new PlaybookScriptSync({
    scope,
    scriptId: work.id,
    focus: { stageId, stepId, episode: 1 },
    transport: {
      read: (id, focus) => {
        readCount++
        return harness.invoke<ScriptView>(peer, 'read', { id, ...(focus ? { focus } : {}) })
      },
      watch: (request, signal) => harness.openWatch(peer, request, signal),
    },
    onView: () => {},
    onFrame: frame => { seenFrames.push(frame) },
  })
  onTestFinished(() => { sync.dispose() })

  const initial = await sync.start()
  expect(initial.revision).toBe(2)
  expect(initial.activeRun).toBeNull()
  expect(readCount).toBe(1)
  await vi.waitFor(() => { expect(seenFrames.some(f => f.kind === 'reset' && f.reason === 'initial')).toBe(true) })

  // 保持在线并在合并窗口内启动运行且核对到 awaiting_checkpoint，触发缓冲淘汰与同修订 cursor_expired。
  const step1 = stepOf(harness.service.read(work.id))
  const quote1 = harness.service.estimate(step1)
  const started1 = harness.service.run(step1, quote1.id, nextRequestId())
  await vi.waitFor(() => { expect(harness.service.reconcile(started1.id).state).toBe('awaiting_checkpoint') })

  await vi.waitFor(() => {
    expect(seenFrames.some(f => f.kind === 'reset' && f.reason === 'cursor_expired')).toBe(true)
  })
  const expiredFrame1 = seenFrames.find(f => f.kind === 'reset' && f.reason === 'cursor_expired')
  expect(expiredFrame1).toMatchObject({
    kind: 'reset',
    reason: 'cursor_expired',
    staleScripts: [{ scriptId: work.id, revision: 2 }],
  })

  // 无需重连或手动调用 refresh()，客户端应主动回查并展示待审候选。
  await vi.waitFor(() => {
    expect(sync.view?.activeRun?.id).toBe(started1.id)
    expect(sync.view?.activeRun?.state).toBe('awaiting_checkpoint')
  })
  expect(sync.view?.revision).toBe(2)
  expect(readCount).toBeGreaterThanOrEqual(2)

  // 采纳第 1 集并切到第 2 集后重连（订阅携带 knownRevisions），再次在线超窗也应上报当前修订并恢复待审状态。
  const adopted1 = harness.service.decide({ scriptId: work.id, expectedRevision: 2 }, started1.id, 'adopt')
  expect(adopted1.revision).toBe(3)
  await sync.select({ focus: { stageId, stepId, episode: 2 } })
  await sync.reconnect()
  expect(sync.view?.revision).toBe(3)
  expect(sync.view?.activeRun).toBeNull()

  const expiredCountBefore = seenFrames.filter(f => f.kind === 'reset' && f.reason === 'cursor_expired').length
  const step2 = stepOf(harness.service.read(work.id, { stageId, stepId, episode: 2 }))
  const quote2 = harness.service.estimate(step2)
  const started2 = harness.service.run(step2, quote2.id, nextRequestId())
  await vi.waitFor(() => { expect(harness.service.reconcile(started2.id).state).toBe('awaiting_checkpoint') })

  await vi.waitFor(() => {
    expect(seenFrames.filter(f => f.kind === 'reset' && f.reason === 'cursor_expired').length).toBeGreaterThan(expiredCountBefore)
  })
  const expiredFrame2 = seenFrames.filter(f => f.kind === 'reset' && f.reason === 'cursor_expired').at(-1)
  expect(expiredFrame2).toMatchObject({
    kind: 'reset',
    reason: 'cursor_expired',
    staleScripts: [{ scriptId: work.id, revision: 3 }],
  })
  await vi.waitFor(() => {
    expect(sync.view?.activeRun?.id).toBe(started2.id)
    expect(sync.view?.activeRun?.state).toBe('awaiting_checkpoint')
  })
  expect(sync.view?.revision).toBe(3)
})

it('SQLite 采纳提交后订阅收到作品、检查点和运行，回滚与重放不产生重复帧', async () => {
  const scope: DocumentScope = { kind: 'canvas', id: newCanvasId() }
  const harness = await createHostHarness({
    resolveContext: () => ({ scope, canAccess: item => item.id === scope.id, approved: () => true }),
  })
  const { ctx, documents } = harness
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
  for (const table of ['script_methods', 'scripts', 'script_checkpoints']) {
    database.registerBackupTable({ table, entityType: table.slice(0, -1) })
  }
  const changed = vi.fn()
  const checkpoint = vi.fn()
  const catalog = createPlaybookCatalog({
    ctx, database, documents, canAccess: item => item.id === scope.id,
    onChanged: changed, onCheckpoint: checkpoint,
  })
  Object.assign(harness.service, catalog)
  const abort = new AbortController()
  onTestFinished(() => { abort.abort() })
  const stream = await harness.openWatch(harness.makePeer(), { scope }, abort.signal)
  const iterator = stream[Symbol.asyncIterator]()
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'reset' })
  const { work, method } = harness.createScriptInScope(scope)
  const scriptId = work.id
  changed.mockClear()
  checkpoint.mockClear()
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'changed', event: { methodId: method.id } })
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'changed', event: { scriptId, revision: 1 } })
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'changed', event: { scriptId, revision: 2 } })
  const runId = brandString<RunView['id']>(uuidv7())
  const chainRunId = brandString<NonNullable<RunView['chainRunId']>>(uuidv7())
  const draft = documents.create(scope, {
    kind: 'text', title: '初稿', content: '重逢', basisRefs: [{ documentId: work.source.documentId, version: work.source.version }],
    ...PERSON_ORIGIN,
  })
  database.transaction(db => {
    db.run(`INSERT INTO script_runs (id, created_at, updated_at, script_id, request_id, request_hash,
      position_json, inputs_json, target_json, state, chain_run_id)
      VALUES (?, 1, 1, ?, ?, 'digest', ?, ?, ?, 'applying', ?)`, [
      runId, scriptId, nextRequestId(), JSON.stringify({ ...work.focus, episodeKey: work.focus.episode }), JSON.stringify([{ ...work.source, position: null }]),
      JSON.stringify({ kind: 'create', title: '初稿' }), chainRunId,
    ])
    db.exec(`CREATE TRIGGER fail_adoption BEFORE UPDATE ON script_runs
      BEGIN SELECT RAISE(ABORT, 'rollback'); END`)
  })
  const commit = () => {
    catalog.commitAdoption({ scriptId, expectedRevision: 2 }, runId, {
      kind: 'document', runId: chainRunId, documentId: draft.id, version: 1,
    })
  }
  expect(() => {
    catalog.commitAdoption({ scriptId, expectedRevision: 0 }, runId, {
      kind: 'document', runId: chainRunId, documentId: draft.id, version: 1,
    })
  }).toThrow(expect.objectContaining({ code: 'HUA_PLY_REVISION_CONFLICT' }))
  expect(catalog.read(scriptId)).toMatchObject({ revision: 2, checkpoints: [] })
  expect(commit).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
  expect(catalog.read(scriptId)).toMatchObject({ revision: 2, checkpoints: [] })
  database.transaction(db => {
    db.exec('DROP TRIGGER fail_adoption')
  })
  commit()
  expect(catalog.read(scriptId, work.focus)).toMatchObject({
    revision: 3, checkpoints: [{ kind: 'adopt', runId, documentId: draft.id }],
  })
  expect(catalog.list(scope).items[0]?.progress.completed).toBe(1)
  const outboxCount = database.read(db => db.all('SELECT entity_type FROM cloud_outbox').length)
  expect(commit).not.toThrow()
  expect(database.read(db => db.all('SELECT entity_type FROM cloud_outbox'))).toHaveLength(outboxCount)
  expect(() => {
    catalog.commitAdoption({ scriptId, expectedRevision: 2 }, runId, {
      kind: 'document', runId: chainRunId, documentId: draft.id, version: 2,
    })
  }).toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT' }))
  expect(changed).toHaveBeenCalledTimes(1)
  expect(checkpoint).toHaveBeenCalledTimes(1)
  const after = catalog.publish(scope, METHOD_DEF)
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'changed', event: { scriptId, revision: 3 } })
  expect(await readNextFrame(iterator)).toMatchObject({
    kind: 'checkpoint', event: { scriptId, revision: 3, seq: 1, documentId: draft.id, version: 1 },
  })
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'run', event: { runId, chainRunId, state: 'adopted' } })
  expect(await readNextFrame(iterator)).toMatchObject({ kind: 'changed', event: { methodId: after.id } })
})
