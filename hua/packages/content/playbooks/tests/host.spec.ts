/** @hua/playbooks Host 插件真实装配测试：Peer 权限与单次报价台账、CHN 工作台链派发与冷启动顺序恢复。 */
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import type { PeerScope, Principal } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import type { CanvasMeta, CanvasService, CanvasWorkspace } from '@hua/canvas'
import * as chains from '@hua/chains'
import type { ModelKey } from '@hua/contracts'
import { Config, HuaDatabase } from '@hua/db'
import * as documents from '@hua/documents'
import { newCanvasId, newProjectId, uuidv7, type CanvasId, type ProjectId } from '@hua/ids'
import * as knowledge from '@hua/knowledge'
import * as playbooks from '@hua/playbooks'
import {
  type MethodDefinition,
  type MethodSnapshot,
  type Quote,
  type RequestId,
  type RunView,
  type ScriptView,
  type StageId,
  type Step,
  type StepId,
} from '@hua/playbooks'
import * as policy from '@hua/policy'
import * as promptPacks from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import * as usage from '@hua/usage'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { restoreWriting } from '../../../agent/agent-wake/src/writing.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    guest: { readonly kind: 'guest' }
  }
}

const tableDraft = '# 第一场 雨夜渡口\n\n阿海提灯走上栈桥。\n阿海：目标：渡河'
const ROUTE = { provider: 'hua-mock', model: 'mock-model' } as const
const stageId = brandString<StageId>('drafts')
const stepId = brandString<StepId>('write')
const METHOD_DEF: MethodDefinition = {
  name: '逐集剧本',
  formatVersion: 1,
  language: 'zh-Hans',
  delivery: { stageId, stepId },
  stages: [{
    id: stageId,
    title: '初稿',
    episodic: { batchSize: 1, resumeStep: stepId, continuity: 0 },
    steps: [{
      id: stepId,
      title: '剧本',
      instruction: '按原文写成第一集剧本',
      scope: 'episode',
      context: [{ kind: 'source' }],
    }],
  }],
}

function createCanvasStub(initial: Map<CanvasId, CanvasMeta>): Pick<CanvasService, 'list' | 'get' | 'canvasForSession' | 'bindSession' | 'create' | 'read' | 'fingerprint'> {
  return {
    create({ title, projectId }) {
      const id = newCanvasId()
      const now = Date.now()
      const meta: CanvasMeta = {
        id,
        title,
        ...(projectId ? { projectId } : {}),
        createdAt: now,
        updatedAt: now,
      }
      initial.set(id, meta)
      return meta
    },
    list(filter?: { readonly projectId?: ProjectId }) {
      const all = [...initial.values()]
      return filter?.projectId ? all.filter(item => item.projectId === filter.projectId) : all
    },
    get(id) {
      const found = initial.get(id)
      if (!found) throw new Error(`missing canvas ${id}`)
      return found
    },
    bindSession(id, sessionId) {
      const found = initial.get(id)
      if (!found) throw new Error(`missing canvas ${id}`)
      const bound = found.sessionId ?? sessionId
      initial.set(id, { ...found, sessionId: bound })
      return bound
    },
    canvasForSession(sessionId) {
      for (const item of initial.values()) {
        if (item.sessionId === sessionId) return item.id
      }
      return undefined
    },
    read(id) {
      return { id, seq: 0, nodes: [], edges: [] }
    },
    fingerprint() {
      return 'canvas-fp'
    },
  }
}

async function openHostInstance(state: {
  readonly home: string
  readonly dbPath: string
  readonly canvases: Map<CanvasId, CanvasMeta>
  readonly workspaces: CanvasWorkspace[]
  readonly quotaSource: { current: 'byok' | 'cloud' }
  readonly llmReply: { current: string }
}, restoreSession?: SessionId) {
  const database = HuaDatabase.open({
    ...Config({}),
    path: state.dbPath,
    backupDirectory: `${state.dbPath}.backups`,
  })
  const ctx = new Context()
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await ctx.fiber.dispose()
    database.close()
  }
  onTestFinished(close)

  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, state.home)
  ctx.provide('huaDb', database)
  ctx.provide('canvas', {
    ...createCanvasStub(state.canvases),
    workspaces: () => state.workspaces,
    projectForSession: (_id: SessionId, cwd?: string) => state.workspaces.find(item => item.path === cwd)?.projectId,
  })
  ctx.provide('connections', {
    sourceFor: () => state.quotaSource.current,
  })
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
  await mountAgentLoopTestHarness(ctx)
  ctx.on('session/flush', () => {})
  const adapter = new MockAdapter(Array.from({ length: 6 }, () => () => textResponse(state.llmReply.current)))
  ctx.llm.registerAdapter([ROUTE.provider], adapter)
  const stream = vi.spyOn(adapter, 'stream')
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)

  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  await ctx.plugin(usage)
  await ctx.plugin(documents)
  await ctx.plugin(promptPacks)
  await ctx.plugin(chains, {
    routes: [ROUTE.model, 'writer', 'large'].map(model => ({
      provider: ROUTE.provider, model,
      price: { currency: 'CNY', input: 1, output: model === 'large' ? 500 : 2, cacheRead: 1, cacheWrite: 1 },
      limits: { maxRepairs: 1, maxInputTokens: 128000, maxTokens: 2048 },
      messageOverheadTokens: 16,
    })),
  })
  if (restoreSession) await ctx.agents.create({ sessionId: restoreSession, meta: { cwd: state.home }, agentOptions: ROUTE })
  await ctx.plugin(playbooks)

  const openSession = async (id: string, model = ROUTE.model) => {
    const { agent } = await ctx.agents.create({
      sessionId: SessionId(id), meta: { cwd: state.home },
      agentOptions: { provider: ROUTE.provider, model },
    })
    return agent
  }

  const makePeer = (principal: Principal = { kind: 'owner' }) => new Peer(ctx, { principal })
  const invoke = <T>(peer: PeerScope, method: string, args: Record<string, unknown> = {}) =>
    ctx.typertGateway.invoke({ namespace: 'playbooks', method, args, peer }) as Promise<T>

  async function waitForWriting(run: RunView, owner: SessionId) {
    const id = run.jobId
    if (!id) throw new Error('写作未派发')
    await vi.waitFor(() => { expect(ctx.jobs.get(id, owner).status).toBe('completed') })
  }

  return { ctx, database, waitForWriting, adapter, stream, openSession, makePeer, invoke, close }
}

async function createPlaybooksHostFixture() {
  const home = await mkdtemp(join(tmpdir(), 'hua-playbooks-host-'))
  onTestFinished(async () => {
    await rm(home, { recursive: true, force: true })
  })
  const dbPath = join(home, 'hua.db')
  const canvases = new Map<CanvasId, CanvasMeta>()
  const quotaSource: { current: 'byok' | 'cloud' } = { current: 'byok' }
  const llmReply = { current: '# 第一场 雨夜渡口\n\n阿海提灯走上栈桥。' }
  const workspaces: CanvasWorkspace[] = []
  const state = { home, dbPath, canvases, quotaSource, llmReply, workspaces }
  const first = await openHostInstance(state)
  return { state, first, reopen: () => openHostInstance(state) }
}

async function openWritingStep(sessionBudget: number, model?: string, episodes = 1, method = METHOD_DEF) {
  const { state, first } = await createPlaybooksHostFixture()
  await first.ctx.plugin(Approval)
  await first.ctx.plugin(kit)
  await first.ctx.plugin(policy, { autonomy: 'ask_every_time', singleCallThreshold: 1, sessionBudget })
  const scope = playbooks.WRITING_SCOPE
  const ownerA = first.makePeer({ kind: 'owner' })
  const definition = model ? {
    ...METHOD_DEF,
    stages: METHOD_DEF.stages.map(stage => ({ ...stage, steps: stage.steps.map(step => ({
      ...step, model: { provider: ROUTE.provider, model },
    })) })),
  } : method
  const published = await first.invoke<MethodSnapshot>(ownerA, 'publish', { scope, definition })
  const sourceDoc = first.ctx.documents.create(scope, {
    kind: 'text',
    title: '原文',
    content: '雨夜渡口，阿海等船。',
    author: 'person',
  })
  const workDraft = await first.invoke<ScriptView>(ownerA, 'create', {
    scope,
    input: {
      title: '渡口',
      methodId: published.id,
      source: { documentId: sourceDoc.id, version: 1 },
    },
  })
  const work = await first.invoke<ScriptView>(ownerA, 'update', {
    edit: { scriptId: workDraft.id, expectedRevision: 1 }, change: { kind: 'setEpisodeCount', count: episodes, confirmed: false },
  })
  const step: Step = {
    scriptId: work.id,
    expectedRevision: work.revision,
    ...work.focus,
  }

  const agent = await first.openSession(playbooks.writingSessionId(work.id))
  return { state, first, agent, ownerA, scope, work, step }
}

it('没有工作区时同名作品并发打开只各建一个会话，归档、恢复和删除跟随作品', async () => {
  const { first, state } = await createPlaybooksHostFixture()
  const { ctx } = first
  const scope = playbooks.WRITING_SCOPE
  const methodId = ctx.playbooks.publish(scope, METHOD_DEF).id
  const create = (text: string) => ctx.playbooks.createFromText(scope, {
    title: '来信', methodId, text, requestId: brandString<RequestId>(uuidv7()),
  }, 'person')
  const one = create('灯塔')
  const two = create('雪原')
  expect(ctx.playbooks.listMethods(scope).defaultMethod?.id).toBe(methodId)
  const a = playbooks.writingSessionId(one.id)
  const b = playbooks.writingSessionId(two.id)
  const archived = new Set<SessionId>()
  const open = vi.fn(async ({ sessionId }: { sessionId: SessionId, cwd: string }) => {
    await first.openSession(sessionId)
    return { sessionId }
  })
  ctx.provide('workspaceRegistry', {
    get archivedSessionIds() { return [...archived] },
    archiveSession: vi.fn(async (id: SessionId) => { archived.add(id) }),
    unarchiveSession: vi.fn(async (id: SessionId) => { archived.delete(id) }),
  })
  ctx.provide('sessionController', {
    resolveAgent: async () => ({ error: { code: 'session/not-found' } }), create: open,
  })
  vi.stubEnv('HUA_HOME', state.home)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const ensure = (id: ScriptView['id']) => ctx.playbooks.ensureSession!(id)
  expect(await Promise.all([ensure(one.id), ensure(two.id), ensure(one.id)])).toEqual([a, b, a])
  expect(open).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenCalledWith({ sessionId: a, cwd: join(state.home, 'writing', one.id) })
  expect(open).toHaveBeenCalledWith({ sessionId: b, cwd: join(state.home, 'writing', two.id) })
  expect(state.workspaces).toHaveLength(0)
  expect(state.canvases.size).toBe(0)
  const edit = { scriptId: one.id, expectedRevision: one.revision }
  const saved = ctx.playbooks.update(edit, { kind: 'archive' })
  expect([...archived]).toEqual([a])
  expect(() => ensure(one.id)).toThrow('HUA_PLY_NOT_FOUND')
  const restored = ctx.playbooks.update({ ...edit, expectedRevision: saved.revision }, { kind: 'unarchive' })
  expect(await ensure(one.id)).toBe(a)
  expect(archived.size).toBe(0)
  ctx.playbooks.remove({ ...edit, expectedRevision: restored.revision })
  expect([...archived]).toEqual([a])
  expect(() => ensure(one.id)).toThrow('HUA_PLY_NOT_FOUND')
  expect(await ensure(two.id)).toBe(b)
  expect(open).toHaveBeenCalledTimes(2)
})

async function openKnowledgeStep() {
  const fixture = await openWritingStep(1)
  const { state, first, work } = fixture
  vi.stubEnv('HUA_HOME', state.home)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const { ctx } = first
  await ctx.plugin(LocalFileSystem, { cwd: state.home })
  await ctx.plugin(knowledge)
  const book = ctx.knowledge.createLibrary({ name: '渡口世界观' })
  const folder = join(state.home, 'knowledge', book.id, '知识库')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, '设定.md'), '午夜渡船只点一盏灯')
  await writeFile(join(folder, '年表.md'), '不应自动携带')
  const owner = { kind: 'work', id: work.id } as const
  ctx.knowledge.reference(owner, book.id, true)
  await ctx.knowledgeFiles.setAlways(book.id, '知识库/设定.md', true)
  return { ...fixture, owner, book, file: join(folder, '设定.md') }
}

it.each(['单步', '连写'] as const)('%s派发前同路径常用资料改写、删除或不可读时拒绝旧报价', async mode => {
  const { state, first, ownerA, step, file, work } = await openKnowledgeStep()
  state.llmReply.current = tableDraft
  const request = { scriptId: work.id, expectedRevision: work.revision, stageId: step.stageId, toEpisode: 1 }
  const single = mode === '单步'
  const estimate = () => first.invoke<Quote | playbooks.AutoWriteQuote>(ownerA,
    single ? 'estimate' : 'estimateAutoWrite', single ? { step } : { request })
  const start = (quoteId: Quote['id'], requestId = uuidv7()) => first.invoke<RunView | playbooks.AutoWriteView>(ownerA,
    single ? 'run' : 'startAutoWrite', { ...(single ? { step } : { request }), quoteId, requestId })
  const quote = await estimate()
  await writeFile(file, '午夜渡船只点两盏灯')
  await expect(start(quote.id)).rejects.toMatchObject({ code: 'HUA_PLY_STALE_INPUT' })
  await rm(file)
  await expect(start(quote.id)).rejects.toMatchObject({ code: 'HUA_PLY_MISSING_INPUT' })
  await mkdir(file)
  await expect(start(quote.id)).rejects.toMatchObject({ code: 'HUA_PLY_MISSING_INPUT' })
  expect(first.adapter.requests).toHaveLength(0)
  expect(first.ctx.playbooks.read(work.id).activeRun).toBeNull()
  await rm(file, { recursive: true })
  await writeFile(file, '午夜渡船只点一盏灯')
  await expect(start(quote.id)).rejects.toMatchObject({ code: 'HUA_PLY_STALE_INPUT' })
  expect(first.adapter.requests).toHaveLength(0)
  await writeFile(file, '午夜渡船只点两盏灯')
  const updated = await estimate()
  expect(updated.id).not.toBe(quote.id)
  const key = uuidv7()
  const started = await start(updated.id, key)
  await rm(file)
  expect((await start(updated.id, key)).id).toBe(started.id)
  await vi.waitFor(() => { expect(first.adapter.requests).toHaveLength(1) })
  expect(JSON.stringify(first.adapter.requests)).toContain('午夜渡船只点两盏灯')
})

it('报价带入作品知识库目录与常用全文，关闭后不能拿旧报价发起写作', async () => {
  const { state, first, agent, ownerA, work, step, owner, book } = await openKnowledgeStep()
  const { ctx } = first
  const conversation = { kind: 'conversation', id: playbooks.writingSessionId(work.id) } as const
  const privateBook = ctx.knowledge.createLibrary({ name: '对话私有资料' })
  ctx.knowledge.reference(conversation, privateBook.id, true)
  ctx.knowledge.reference(conversation, book.id, false)
  const other = join(state.home, 'knowledge', privateBook.id, '知识库')
  await mkdir(other, { recursive: true })
  await writeFile(join(other, '仅对话.md'), '私人笔记')
  await ctx.knowledgeFiles.setAlways(privateBook.id, '知识库/仅对话.md', true)
  const estimate = () => first.invoke<Quote>(ownerA, 'estimate', { step })
  const start = (quote: Quote) => first.invoke<RunView>(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
  const initial = await estimate()
  ctx.knowledge.reference(owner, book.id, false)
  await expect(start(initial)).rejects.toBeDefined()
  expect(first.adapter.requests).toHaveLength(0)
  ctx.knowledge.reference(owner, book.id, true)
  await first.waitForWriting(await start(await estimate()), agent.id)
  const request = JSON.stringify(first.adapter.requests)
  expect(request).toContain('午夜渡船只点一盏灯')
  expect(request).toContain('年表.md')
  expect(request).not.toContain('不应自动携带')
  expect(request).not.toContain('私人笔记')
  expect(request).not.toContain('仅对话.md')
  expect(ctx.playbooks.read(work.id).creativeNotes).toBeFalsy()
})

it('工作台通过 Remote 逐处确认，只将勾选的更新写入一个新版本', async () => {
  const { state, first, agent, ownerA, work, step } = await openWritingStep(1)
  const { documents } = first.ctx
  const write = async (target: Step) => {
    const quote = await first.invoke<Quote>(ownerA, 'estimate', { step: target })
    const run = await first.invoke<RunView>(ownerA, 'run', { step: target, quoteId: quote.id, requestId: uuidv7() })
    await first.waitForWriting(run, agent.id)
    return run.id
  }
  state.llmReply.current = tableDraft
  const initial = await first.invoke<ScriptView>(ownerA, 'decide', {
    edit: { scriptId: work.id, expectedRevision: step.expectedRevision }, runId: await write(step), action: 'adopt',
  })
  const draft = initial.checkpoints[0]!
  documents.save(work.source.documentId, '清晨渡口，阿海等人。', { author: 'person', expectedVersion: 1 })
  const edit = { scriptId: work.id, expectedRevision: initial.revision }
  state.llmReply.current = tableDraft.replace('雨夜', '清晨').replace('渡河', '等人')
  const runId = await write({ ...step, ...edit, syncDrafts: [draft.id] })
  const preview = await first.invoke<ScriptView>(ownerA, 'read', { id: work.id, suggestions: true })
  expect(preview.suggestions).toHaveLength(2)
  expect(documents.read(draft.documentId).version).toBe(1)
  expect(JSON.stringify(first.adapter.requests.at(-1)?.messages)).toContain('只修改当前稿')
  await first.invoke<ScriptView>(ownerA, 'decide', { edit, runId, action: { acceptChanges: [1] } })
  expect(documents.read(draft.documentId)).toMatchObject({ version: 2, content: tableDraft.replace('雨夜', '清晨') })
  expect(first.adapter.requests).toHaveLength(2)
})

it('跨集重跑在实际模型消息中使用最新原文、所选资料和指定采用稿，重启后保持不变仍可交接', async () => {
  const { state, first, agent, ownerA, work } = await openWritingStep(1, undefined, 2, {
    ...METHOD_DEF, formatVersion: 2, stages: METHOD_DEF.stages.map(stage => ({
      ...stage, episodic: { batchSize: 1, resumeStep: stepId, continuity: 1 },
      steps: stage.steps.map(step => ({ ...step, context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }] })),
    })),
  })
  state.llmReply.current = '# 第一场 雨夜渡口\n\n阿海提灯走上栈桥。\n阿海：目标：渡河'
  const { playbooks: service, documents } = first.ctx
  const edit = (episode: number) => ({
    scriptId: work.id, expectedRevision: service.read(work.id).revision, ...work.focus, episode,
  })
  async function write(step: Step) {
    const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
    const run = await first.invoke<RunView>(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
    await first.waitForWriting(run, agent.id)
    return run.id
  }
  async function adopt(step: Step) {
    const runId = await write(step)
    return first.invoke<ScriptView>(ownerA, 'decide', { edit: { scriptId: work.id, expectedRevision: step.expectedRevision }, runId, action: 'adopt' })
  }
  const upstream = (await adopt(edit(1))).checkpoints[0]!
  const character = service.update(edit(2), { kind: 'addCharacter', profile: { name: '小雪', goal: '赶上末班船' } }).characters!.find(card => card.name === '小雪')!
  service.update(edit(2), { kind: 'selectCharacters', position: { ...work.focus, episode: 2 }, ids: [character.id] })
  const original = (await adopt(edit(2))).checkpoints[0]!
  expect(JSON.stringify(first.adapter.requests.at(-1)?.messages)).toContain('赶上末班船')
  service.update(edit(2), { kind: 'editCharacter', id: character.id, patch: { goal: '寻找失踪的船长' } })
  const revise = (version: number, text: string) => {
    documents.save(upstream.documentId, text + '\n阿海：目标：渡河', { author: 'person', expectedVersion: version - 1 })
    service.amend(edit(1), { documentId: upstream.documentId, version })
  }
  revise(2, '采用稿里点了三盏红灯')
  const material = service.update(edit(2), { kind: 'addMaterial', title: '港口初稿', text: '旧港口资料' }).supplements![0]!
  service.update(edit(2), { kind: 'renameMaterial', documentId: material.documentId, title: '港口' })
  service.update(edit(2), { kind: 'selectMaterials', position: { ...work.focus, episode: 2 }, documentIds: [material.documentId] })
  documents.save(material.documentId, '新港口只有白帆', { author: 'person', expectedVersion: 1 })
  documents.save(work.source.documentId, '原文改为冬天', { author: 'person', expectedVersion: 1 })
  documents.save(upstream.documentId, '未采用的黄灯\n阿海：目标：渡河', { author: 'person', expectedVersion: 2 })
  const preview = service.read(work.id, edit(2))
  expect(preview.progress.completed).toBe(2)
  expect(preview.references).toMatchObject([{ version: 2 }, { title: '港口', version: 2 }, { version: 2, pendingVersion: 3 }])
  expect(() => service.estimate(edit(2))).toThrow('HUA_PLY_STALE_INPUT')
  const step = { ...edit(2), referenceKey: preview.referenceKey!, authorRequest: '删掉旁白' }
  const runId = await write(step)
  const sent = JSON.stringify(first.adapter.requests.at(-1)?.messages)
  for (const text of ['采用稿里点了三盏红灯', '新港口只有白帆', '原文改为冬天', '删掉旁白', '寻找失踪的船长']) expect(sent).toContain(text)
  expect(sent).not.toMatch(/未采用的黄灯|旧港口资料|赶上末班船/)
  expect(documents.read(original.documentId).version).toBe(1)
  const result = await first.invoke<ScriptView>(ownerA, 'decide', {
    edit: { scriptId: work.id, expectedRevision: step.expectedRevision }, runId, action: 'adopt',
  })
  expect(result.checkpoints.at(-1)?.version).toBe(2)
  service.amend(edit(1), { documentId: upstream.documentId, version: 3 })
  const changed = service.read(work.id, edit(2))
  const kept = service.amend({ ...edit(2), keepChanges: changed.keepChanges! }, { documentId: original.documentId, version: 2 })
  expect(kept.changes).toEqual([])
  expect(kept.actions).toContain('handoff')
  documents.save(original.documentId, '只修改末稿\n阿海：目标：渡河', { author: 'person', expectedVersion: 2 })
  const revised = service.amend(edit(2), { documentId: original.documentId, version: 3 })
  expect(revised.actions).toContain('handoff')
  expect(first.adapter.requests).toHaveLength(3)
  await first.close()
  const restarted = await openHostInstance(state)
  expect(restarted.ctx.playbooks.handoff(work.id, 2)).toMatchObject({ documentId: original.documentId, version: 3 })
  restarted.ctx.documents.save(upstream.documentId, '上游又改了\n阿海：目标：渡河', { author: 'person', expectedVersion: 3 })
  restarted.ctx.playbooks.amend({ scriptId: work.id, ...work.focus, episode: 1, expectedRevision: revised.revision }, { documentId: upstream.documentId, version: 4 })
  const again = restarted.ctx.playbooks.read(work.id, kept.focus)
  expect(again.keepChanges).toBeTruthy()
  expect(again.keepChanges).not.toBe(changed.keepChanges)
  expect(again.actions).not.toContain('handoff')
})

it('工作台逐集写作与采纳只产生三次写稿请求，不向会话投递完成消息', async () => {
  const { state, first, ownerA, agent, work } = await openWritingStep(1, undefined, 3)
  state.llmReply.current = tableDraft
  let current = work
  for (let episode = 1; episode <= 3; episode++) {
    const step = { scriptId: current.id, expectedRevision: current.revision, ...current.focus }
    const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
    const run = await first.invoke<RunView>(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
    await first.waitForWriting(run, agent.id)
    await agent.whenIdle()
    expect(first.adapter.requests).toHaveLength(episode)
    if (episode > 1) {
      expect(current.characters).toMatchObject([{ name: '阿海', selected: true }])
      expect(JSON.stringify(first.adapter.requests[episode - 1]?.messages)).toContain('渡河')
    }
    current = await first.invoke<ScriptView>(ownerA, 'decide', {
      edit: { scriptId: current.id, expectedRevision: current.revision }, runId: run.id, action: 'adopt',
    })
  }
  expect(current.checkpoints).toHaveLength(3)
  expect(agent.inbox.nextStep).toHaveLength(0)
  expect(agent.inbox.nextTurn).toHaveLength(0)
})

it('助手发起的写作在稿件完成后只唤醒原会话一次，即使没有根工具调用标识', async () => {
  const { first, agent, scope, step } = await openWritingStep(1)
  const run = playbooks.runWithPlaybookToolInvocation({
    author: { author: 'agent', sessionId: agent.id, callId: ToolCallId('write') },
    owner: agent, scope, approved: () => true,
  }, () => {
    const quote = first.ctx.playbooks.estimate(step)
    return first.ctx.playbooks.run(step, quote.id, brandString<RequestId>(uuidv7()))
  })
  await first.waitForWriting(run, agent.id)
  await agent.whenIdle()
  expect(playbooks.pendingWritingNotices(first.database)).toEqual([])
  expect(first.adapter.requests).toHaveLength(2)
  expect(first.adapter.requests[1]?.messages.some(message => message.source?.kind === 'tool-jobs')).toBe(true)
})

it.each(['automatic', 'open', 'create', 'cwd'] as const)('普通会话经 %s 发起，作品会话接收通知并独立于画布自动采纳', async mode => {
  const { state, first } = await createPlaybooksHostFixture()
  const { ctx } = first
  await ctx.plugin(kit)
  state.llmReply.current = tableDraft
  const agent = await first.openSession('ordinary')
  const call = {}
  const projectId = newProjectId()
  if (mode === 'cwd') {
    state.workspaces.push({ projectId, path: state.home, title: '渡口', sessionIds: [] })
  } else if (mode !== 'automatic') {
    const canvas = ctx.canvas.create({ title: '渡口' })
    ctx.canvasSelection.select(ctx.canvas, agent.session, canvas.id, mode)
  }
  const scope = playbooks.WRITING_SCOPE
  const access = {
    author: { author: 'agent' as const, sessionId: agent.id, callId: ToolCallId('write') },
    owner: agent, scope, approved: () => true,
  }
  const work = playbooks.runWithPlaybookToolInvocation(access, () => {
    const method = ctx.playbooks.publish(scope, {
      ...METHOD_DEF, formatVersion: 2, stages: [{ id: stageId, title: '初稿', steps: [{
        id: stepId, title: '剧本', instruction: '写全剧', scope: 'series', checkpoint: 'auto_if_ready', context: [{ kind: 'source' }],
      }] }],
    })
    const doc = ctx.documents.create(scope, { kind: 'text', title: '原文', content: '雨夜', author: 'person' })
    return ctx.playbooks.create(scope, { title: '渡口', methodId: method.id, source: { documentId: doc.id, version: 1 } })
  })
  const writer = await first.openSession(playbooks.writingSessionId(work.id))
  const run = ctx.canvasSelection.run(call, () => playbooks.runWithPlaybookToolInvocation(access, () => {
    const step = { scriptId: work.id, expectedRevision: work.revision, ...work.focus }
    const quote = ctx.playbooks.estimate(step)
    return ctx.playbooks.run(step, quote.id, brandString<RequestId>(uuidv7()))
  }))
  state.workspaces.length = 0
  state.canvases.clear()
  await first.waitForWriting(run, writer.id)
  await writer.whenIdle()
  expect(ctx.playbooks.read(run.scriptId).checkpoints).toMatchObject([{ runId: run.id, kind: 'adopt' }])
  expect(first.adapter.requests).toHaveLength(2)
  expect(ctx.jobs.list(agent.id)).toHaveLength(0)
  expect(ctx.chains.get(run.chainRunId!, writer.id).id).toBe(run.chainRunId)
  expect(() => ctx.chains.get(run.chainRunId!, agent.id)).toThrow('HUA_CHAIN_FORBIDDEN')
})

it.each(['job-limit', 'throw', 'cancel'] as const)('派发同步结束（%s）不保留待补发会话', async mode => {
  const { first, agent, scope, step } = await openWritingStep(1)
  const { ctx } = first
  if (mode === 'job-limit') {
    vi.spyOn(ctx.jobs, 'start').mockImplementationOnce(() => { throw new Error('JOB_LIMIT_REACHED') })
  } else if (mode === 'throw') {
    vi.spyOn(ctx.playbookChains, 'run').mockImplementationOnce(() => { throw new chains.ChainError('HUA_CHAIN_FORBIDDEN') })
  } else {
    ctx.on('hua/chains/progress', event => { ctx.chains.cancel(event.runId) })
  }
  const dispatch = () => playbooks.runWithPlaybookToolInvocation({
    author: { author: 'agent', sessionId: agent.id, callId: ToolCallId('write') },
    owner: agent, scope, approved: () => true,
  }, () => {
    const quote = ctx.playbooks.estimate(step)
    return ctx.playbooks.run(step, quote.id, brandString<RequestId>(uuidv7()))
  })
  if (mode === 'throw') expect(dispatch).toThrow()
  else expect(dispatch().state).toBe(mode === 'cancel' ? 'cancelled' : 'interrupted')
  expect(first.database.read(db => db.all('SELECT pending_agent_session FROM script_runs'))).toEqual([{ pending_agent_session: null }])
  expect(playbooks.pendingWritingNotices(first.database)).toEqual([])
  expect(first.adapter.requests).toHaveLength(0)
})

it.each(['writer', 'missing'])('按步骤模型 %s 报价并记账，缺失时跟随作品', async model => {
  const { first, ownerA, step, agent } = await openWritingStep(1, model)
  const { ctx } = first
  vi.spyOn(ctx.llm, 'listProviders').mockReturnValue([{ id: ROUTE.provider, name: 'Local' }])
  const list = vi.spyOn(ctx.llm, 'listModels').mockResolvedValue([])
  const fallback = await first.invoke<Quote>(ownerA, 'estimate', { step })
  expect(fallback.route).toEqual({ ...ROUTE, mode: 'fallback' })
  list.mockResolvedValue([{ provider: ROUTE.provider, id: 'writer', name: 'Writer' }])
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const actual = model === 'writer' ? 'writer' : ROUTE.model
  expect(quote.route).toMatchObject({ model: actual })
  if (model === 'writer') {
    expect(quote.ceiling).toEqual(fallback.ceiling)
    expect(quote.id).not.toBe(fallback.id)
    await expect(first.invoke(ownerA, 'run', {
      step, quoteId: fallback.id, requestId: uuidv7(),
    })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })
  }
  await first.invoke(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
  await vi.waitFor(() => {
    expect(ctx.huaDb.read(db => db.all("SELECT model_key FROM usage_records WHERE call_ref GLOB 'chain:*'")))
      .toEqual([{ model_key: ROUTE.provider + '/' + actual }])
  })
  expect(agent.model.current()).toMatchObject(ROUTE)
})

it('按步骤选定的高价模型检查预算，不派发超额写作', async () => {
  const { first, ownerA, step } = await openWritingStep(1, 'large')
  vi.spyOn(first.ctx.llm, 'listProviders').mockReturnValue([{ id: ROUTE.provider, name: 'Local' }])
  vi.spyOn(first.ctx.llm, 'listModels').mockResolvedValue([{ provider: ROUTE.provider, id: 'large', name: 'Large' }])
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  expect(quote.ceiling.amount).toBeGreaterThan(1)
  await expect(first.invoke(ownerA, 'run', {
    step, quoteId: quote.id, requestId: uuidv7(),
  })).rejects.toMatchObject({ code: 'HUA_PLY_BUDGET_EXCEEDED' })
  expect(first.stream).not.toHaveBeenCalled()
})

it('只返回可枚举模型的标识和名称，隔离单个提供方的目录错误', async () => {
  const { first, ownerA, scope } = await openWritingStep(1)
  vi.spyOn(first.ctx.llm, 'listProviders').mockReturnValue([{ id: 'local', name: 'Local' }, { id: 'other', name: 'Other' }])
  vi.spyOn(first.ctx.llm, 'listModels').mockImplementation(async provider => {
    if (provider === 'other') throw new Error('offline')
    return [{ provider, id: 'draft', name: 'Writer', description: 'internal' }]
  })
  expect(await first.invoke(ownerA, 'listModels', { scope })).toEqual([
    { provider: 'local', providerName: 'Local', model: 'draft', name: 'Writer' },
  ])
})

it.each([false, true])('工作台有报价但会话预算为零时不派发写作，直接生成 %s', async direct => {
  const { first, agent, ownerA, step } = await openWritingStep(0)
  first.ctx.huaPolicy.setDirect(agent.session, direct)
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  expect(quote.ceiling.currency).toBe('CNY')
  expect(quote.ceiling.amount).toBeGreaterThan(0)
  await expect(first.invoke(ownerA, 'run', {
    step, quoteId: quote.id, requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_BUDGET_EXCEEDED' })
  expect(first.ctx.jobs.list(agent.id)).toHaveLength(0)
  expect(first.stream).not.toHaveBeenCalled()
})

it('工作台按运行时的已用金额和在途预留核对绑定会话的剩余额度', async () => {
  const { first, agent, ownerA, step } = await openWritingStep(1)
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const sessionId = agent.session.id
  expect(quote.ceiling.amount).toBeLessThan(0.5)
  usage.recordUsage(first.ctx, {
    sessionId, callRef: 'prior-call', source: 'byok', modelKey: ROUTE.model, currency: 'CNY',
    metric: 'tokens', quantity: 100, costRef: 0.5, latencyMs: 1, outcome: 'succeeded',
  })
  const release = first.ctx.huaUsage.registerReservations((_db, id) => id === sessionId
    ? [{ tool: 'chain_run', amount: 0.5, currency: 'CNY' }] : [])
  try {
    await expect(first.invoke(ownerA, 'run', {
      step, quoteId: quote.id, requestId: brandString<RequestId>(uuidv7()),
    })).rejects.toMatchObject({ code: 'HUA_PLY_BUDGET_EXCEEDED' })
    expect(first.stream).not.toHaveBeenCalled()
  } finally {
    release()
  }
  const retry = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const retried = await first.invoke<RunView>(ownerA, 'run', { step, quoteId: retry.id, requestId: brandString<RequestId>(uuidv7()) })
  await first.waitForWriting(retried, agent.id)
  await vi.waitFor(() => { expect(first.stream).toHaveBeenCalledOnce() })
})

it('工作台无法读取会话用量时停止派发并说明无法核对预算', async () => {
  const { first, ownerA, step } = await openWritingStep(1)
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  vi.spyOn(first.ctx.huaUsage, 'summary').mockImplementationOnce(() => { throw new Error('usage unavailable') })
  await expect(first.invoke(ownerA, 'run', {
    step, quoteId: quote.id, requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_BUDGET_UNAVAILABLE' })
  expect(first.stream).not.toHaveBeenCalled()
})

it('按认证 Peer、文字创作域和单次报价台账执行 Remote 估价、派发与采纳', async () => {
  const { state, first, agent, ownerA, scope, work, step } = await openWritingStep(1)
  state.llmReply.current = tableDraft
  const approval = vi.spyOn(first.ctx.approval, 'request').mockResolvedValue('rejected')
  const ownerB = first.makePeer({ kind: 'owner' })
  const guest = first.makePeer({ kind: 'guest' })

  await expect(first.invoke(guest, 'list', { scope })).rejects.toMatchObject({ code: 'remote-access/denied' })
  await expect(first.invoke(ownerA, 'list', { scope: { kind: 'canvas', id: newCanvasId() } }))
    .rejects.toMatchObject({ code: 'HUA_PLY_NOT_FOUND' })

  // 直接不经 Peer 调用 Host 服务不得恒放行审批或签发发起人。
  const hostOnlyQuote = first.ctx.playbooks.estimate(step)
  expect(() => first.ctx.playbooks.run(step, hostOnlyQuote.id, brandString<RequestId>(uuidv7())))
    .toThrow('HUA_PLY_APPROVAL_REQUIRED')
  expect(first.stream).not.toHaveBeenCalled()

  // ownerA 估价后，ownerB 不能盗用该 quoteId；切换模型或额度来源也会使该次报价审批失效。
  const quote1 = await first.invoke<Quote>(ownerA, 'estimate', { step })
  await expect(first.invoke(ownerB, 'run', {
    step,
    quoteId: quote1.id,
    requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })

  state.quotaSource.current = 'cloud'
  await expect(first.invoke(ownerA, 'run', {
    step,
    quoteId: quote1.id,
    requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })
  state.quotaSource.current = 'byok'

  const quote2 = await first.invoke<Quote>(ownerA, 'estimate', { step })
  agent.model.select({ provider: ROUTE.provider, model: 'other-model' })
  await expect(first.invoke(ownerA, 'run', {
    step,
    quoteId: quote2.id,
    requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })
  agent.model.select(ROUTE)
  expect(first.stream).not.toHaveBeenCalled()

  // 同一 Peer 估算并运行后若拒绝候选（修订仍为 1），已消费的报价不能用于第二次运行，必须重新估价批准。
  const rejectedQuote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const rejectedRun = await first.invoke<RunView>(ownerA, 'run', {
    step,
    quoteId: rejectedQuote.id,
    requestId: brandString<RequestId>(uuidv7()),
  })
  await vi.waitFor(async () => {
    const view = await first.invoke<ScriptView>(ownerA, 'read', { id: work.id })
    expect(view.activeRun?.state).toBe('awaiting_checkpoint')
  })
  await first.invoke<ScriptView>(ownerA, 'decide', {
    edit: { scriptId: work.id, expectedRevision: 2 },
    runId: rejectedRun.id,
    action: 'reject',
  })
  await expect(first.invoke(ownerA, 'run', {
    step,
    quoteId: rejectedQuote.id,
    requestId: brandString<RequestId>(uuidv7()),
  })).rejects.toMatchObject({ code: 'HUA_PLY_APPROVAL_REQUIRED' })
  expect(first.stream).toHaveBeenCalledTimes(1)

  // 重新估价并由同一 Peer 批准运行；即使发起 Peer 随后断开，后台结算仍推进到待审且新连接可采纳。
  const approvedQuote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const requestId = brandString<RequestId>(uuidv7())
  const started = await first.invoke<RunView>(ownerA, 'run', {
    step,
    quoteId: approvedQuote.id,
    requestId,
  })
  await ownerA.dispose()
  await expect(first.invoke(ownerA, 'read', { id: work.id })).rejects.toMatchObject({ code: 'gateway/peer-disposed' })

  await vi.waitFor(async () => {
    const view = await first.invoke<ScriptView>(ownerB, 'read', { id: work.id })
    expect(view.activeRun?.state).toBe('awaiting_checkpoint')
  })
  expect(first.stream).toHaveBeenCalledTimes(2)
  expect(approval).not.toHaveBeenCalled()

  const adopted = await first.invoke<ScriptView>(ownerB, 'decide', {
    edit: { scriptId: work.id, expectedRevision: 2 },
    runId: started.id,
    action: 'adopt',
  })
  expect(adopted.revision).toBe(3)
  expect(adopted.checkpoints).toHaveLength(1)
  expect(adopted.checkpoints[0]).toMatchObject({ kind: 'adopt', seq: 1, version: 1 })
  const handoff = await first.invoke<{ documentId: documents.DocumentId; version: number }>(ownerB, 'handoff', {
    id: work.id,
    episode: 1,
  })
  expect(first.ctx.documents.history(handoff.documentId)[0]).toMatchObject({ version: 1, author: 'person' })
  expect(first.ctx.documents.read(handoff.documentId, { version: handoff.version }).content)
    .toContain('阿海提灯走上栈桥')
})

it.each(['person', 'agent', 'open'])('冷启动核对 %s 发起的中断写作与已提交检查点，仅助手保留待投递记录', async author => {
  const { state, first, reopen } = await createPlaybooksHostFixture()
  const canvas = first.ctx.canvas.create({ title: '恢复画布' })
  const scope = playbooks.WRITING_SCOPE
  const peer = first.makePeer({ kind: 'owner' })

  const method = await first.invoke<MethodSnapshot>(peer, 'publish', { scope, definition: METHOD_DEF })
  const sourceDoc = first.ctx.documents.create(scope, {
    kind: 'text',
    title: '原文',
    content: '海雾散开。',
    author: 'person',
  })

  // 作品 A：模拟进程在链运行中突发性崩溃（未执行优雅 dispose），冷启动须先由 CHN 标为 interrupted，再由 PLY 单实例恢复同步为 interrupted。
  const enteredStream = Promise.withResolvers<undefined>()
  const holdStream = Promise.withResolvers<undefined>()
  first.stream.mockImplementationOnce(async function* () {
    enteredStream.resolve(undefined)
    await holdStream.promise
    const text = '# 永不送达'
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const workADraft = await first.invoke<ScriptView>(peer, 'create', {
    scope,
    input: {
      title: '作品A',
      methodId: method.id,
      source: { documentId: sourceDoc.id, version: 1 },
    },
  })
  const workA = await first.invoke<ScriptView>(peer, 'update', {
    edit: { scriptId: workADraft.id, expectedRevision: 1 }, change: { kind: 'setEpisodeCount', count: 1, confirmed: false },
  })
  const agent = await first.openSession(playbooks.writingSessionId(workA.id))
  const stepA: Step = { scriptId: workA.id, expectedRevision: 2, ...workA.focus }
  const quoteA = await first.invoke<Quote>(peer, 'estimate', { step: stepA })
  const reqA = brandString<RequestId>(uuidv7())
  await first.ctx.plugin(kit)
  const writer = author === 'open' ? await first.openSession('ordinary') : agent
  const call = {}
  if (author === 'open') {
    first.ctx.canvasSelection.select(first.ctx.canvas, writer.session, canvas.id, 'open')
    first.ctx.canvasSelection.target(first.ctx.canvas, writer.session, call)
  }
  const runA = author === 'person'
    ? await first.invoke<RunView>(peer, 'run', { step: stepA, quoteId: quoteA.id, requestId: reqA })
    : first.ctx.canvasSelection.run(call, () => playbooks.runWithPlaybookToolInvocation({
      author: { author: 'agent', sessionId: writer.id, callId: ToolCallId('write') },
      owner: writer, scope, approved: () => true,
    }, () => first.ctx.playbooks.run(stepA, quoteA.id, reqA)))
  await enteredStream.promise

  // 作品 B：候选已生成，采纳写完 DOC 与 chain_applications 证据后、标记 applied 与检查点前崩溃。
  const workBDraft = await first.invoke<ScriptView>(peer, 'create', {
    scope,
    input: {
      title: '作品B',
      methodId: method.id,
      source: { documentId: sourceDoc.id, version: 1 },
    },
  })
  const workB = await first.invoke<ScriptView>(peer, 'update', {
    edit: { scriptId: workBDraft.id, expectedRevision: 1 }, change: { kind: 'setEpisodeCount', count: 1, confirmed: false },
  })
  await first.openSession(playbooks.writingSessionId(workB.id))
  const stepB: Step = { scriptId: workB.id, expectedRevision: 2, ...workB.focus }
  const quoteB = await first.invoke<Quote>(peer, 'estimate', { step: stepB })
  const runB = await first.invoke<RunView>(peer, 'run', {
    step: stepB,
    quoteId: quoteB.id,
    requestId: brandString<RequestId>(uuidv7()),
  })
  await vi.waitFor(async () => {
    const view = await first.invoke<ScriptView>(peer, 'read', { id: workB.id })
    expect(view.activeRun?.state).toBe('awaiting_checkpoint')
  })

  first.database.transaction(db => {
    db.exec(`CREATE TRIGGER crash_before_applied BEFORE UPDATE ON chain_applications WHEN NEW.state='applied'
      BEGIN SELECT RAISE(ABORT, 'crash'); END`)
  })
  await expect(first.invoke(peer, 'decide', {
    edit: { scriptId: workB.id, expectedRevision: 2 },
    runId: runB.id,
    action: 'adopt',
  })).rejects.toMatchObject({ code: 'HUA_PLY_OUTCOME_UNKNOWN' })
  first.database.transaction(db => {
    db.exec('DROP TRIGGER crash_before_applied')
  })

  // 备份崩溃瞬间的 SQLite 文件（此时 chain_runs 与 script_runs 仍处于 running / applying），再关闭旧实例并从崩溃快照冷启动。
  expect(first.stream).toHaveBeenCalledTimes(2)
  const crashedSnapshot = first.database.backup()
  holdStream.resolve(undefined)
  await first.waitForWriting(runA, agent.id)
  await agent.whenIdle()
  await first.close()
  await rm(`${state.dbPath}-wal`, { force: true })
  await rm(`${state.dbPath}-shm`, { force: true })
  await copyFile(crashedSnapshot, state.dbPath)
  await rm(crashedSnapshot, { force: true })

  const restarted = await reopen()
  const nextPeer = restarted.makePeer({ kind: 'owner' })

  const afterA = await restarted.invoke<ScriptView>(nextPeer, 'read', { id: workA.id })
  expect(afterA.activeRun).toBeNull()
  expect(await restarted.invoke<RunView>(nextPeer, 'reconcile', { runId: runA.id })).toMatchObject({
    id: runA.id,
    state: 'interrupted',
  })

  const afterB = await restarted.invoke<ScriptView>(nextPeer, 'read', { id: workB.id })
  expect(afterB.revision).toBe(4)
  expect(afterB.characterSync).toMatchObject([{ state: 'failed', reason: 'model_unavailable' }])
  expect(afterB.activeRun).toBeNull()
  expect(afterB.checkpoints).toHaveLength(1)
  expect(afterB.checkpoints[0]).toMatchObject({ runId: runB.id, kind: 'adopt', seq: 1, version: 1 })
  expect(restarted.ctx.documents.list(scope, { kind: 'script' })).toHaveLength(1)
  expect(playbooks.pendingWritingNotices(restarted.database)).toEqual(author === 'person' ? [] : [{
    id: runA.id, scriptId: workA.id, sessionId: agent.id, chainRunId: runA.chainRunId, state: 'interrupted',
  }])
  expect(restarted.stream).not.toHaveBeenCalled()
  const restored = await restarted.openSession(agent.id)
  restarted.ctx.provide('sessionController', { resolveAgent: () => ({ agent: restored }) })
  await restarted.ctx.plugin({
    name: 'writing-recovery',
    inject: ['agents', 'sessionController', 'sessions'],
    apply(ctx: Context) { restoreWriting(ctx, false) },
  })
  await vi.waitFor(() => { expect(playbooks.pendingWritingNotices(restarted.database)).toEqual([]) })
  await restored.whenIdle()
  expect(restarted.adapter.requests).toHaveLength(author === 'person' ? 0 : 1)
  if (author !== 'person') expect(JSON.stringify(restarted.adapter.requests[0]?.messages)).toContain(runA.id)
}, 15_000)

it('默认人物参考进入模型请求和会话记录，整理失败保留采用稿，显式重试复用写作用量且不覆盖作者', async () => {
  const { first, ownerA, agent, step, work } = await openWritingStep(1)
  const { ctx, invoke } = first
  ctx.huaPolicy.setDirect(agent.session, true)
  const change = (revision: number, change: playbooks.ScriptChange) => invoke<ScriptView>(ownerA, 'update', {
    edit: { scriptId: work.id, expectedRevision: revision }, change,
  })
  const created = await change(step.expectedRevision, { kind: 'addCharacter', profile: { name: '阿海', goal: '寻找渡船' } })
  const id = created.characters![0]!.id
  const writing = { ...step, expectedRevision: created.revision }
  const quote = await invoke<Quote>(ownerA, 'estimate', { step: writing })
  const run = await invoke<RunView>(ownerA, 'run', { step: writing, quoteId: quote.id, requestId: uuidv7() })
  await first.waitForWriting(run, agent.id)
  const log = (await agent.session.readEvents()).filter(event => event.type === 'hua/chain-request')
  expect(JSON.stringify(first.adapter.requests[0]?.messages)).toContain('寻找渡船')
  expect(JSON.stringify(log)).toContain('寻找渡船')
  const decision = { edit: { scriptId: work.id, expectedRevision: created.revision }, runId: run.id, action: 'adopt' }
  const adopted = await invoke<ScriptView>(ownerA, 'decide', decision)
  expect(adopted.checkpoints).toHaveLength(1)
  const read = () => ctx.playbooks.read(work.id)
  await vi.waitFor(() => { expect(read().characterSync?.[0]?.state).toBe('failed') })
  const failed = read()
  expect(failed.finalDrafts).toHaveLength(1)
  await invoke(ownerA, 'decide', decision)
  expect(first.stream).toHaveBeenCalledTimes(2)
  const retry = { kind: 'retryCharacters', checkpointId: failed.characterSync![0]!.checkpointId } as const
  const candidate = { name: '阿海', goal: '回家', personality: '勇敢', relationships: '', address: '', quote: '阿海提灯走上栈桥。' }
  first.stream.mockImplementationOnce(async function* () { yield* textResponse('- ' + JSON.stringify(candidate)) })
  await change(failed.revision, retry)
  await expect(change(failed.revision, retry)).rejects.toMatchObject({ code: 'HUA_PLY_REVISION_CONFLICT' })
  await vi.waitFor(() => { expect(read().characterSync).toBeUndefined() })
  expect(read().characters).toMatchObject([{
    id, goal: '寻找渡船', personality: '勇敢', differences: [{ field: 'goal', proposed: '回家', quote: candidate.quote }],
  }])
  expect(first.stream).toHaveBeenCalledTimes(3)
  expect(ctx.huaDb.read(db => db.all("SELECT session_id FROM usage_records WHERE call_ref GLOB 'chain:*'")))
    .toEqual(Array.from({ length: 3 }, () => ({ session_id: agent.id })))
})

it('已结算的整理在保存设定前中断，重启从原链恢复，未再发起模型调用', async () => {
  const { state, first, agent, ownerA, step, work } = await openWritingStep(1)
  first.ctx.huaPolicy.setDirect(agent.session, true)
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const run = await first.invoke<RunView>(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
  await first.waitForWriting(run, agent.id)
  first.database.transaction(db => {
    db.exec(`CREATE TRIGGER stop_character_write BEFORE UPDATE ON scripts
      WHEN json_extract(OLD.characters_json, '$.jobs[0].dispatched') = 1
      BEGIN SELECT RAISE(ABORT, 'stop'); END`)
  })
  const profile = { name: '阿海', goal: '渡河', personality: '', relationships: '', address: '', quote: '阿海提灯走上栈桥。' }
  first.stream.mockImplementationOnce(async function* () { yield* textResponse('- ' + JSON.stringify(profile)) })
  await first.invoke(ownerA, 'decide', {
    edit: { scriptId: work.id, expectedRevision: work.revision }, runId: run.id, action: 'adopt',
  })
  await vi.waitFor(() => {
    expect(first.database.read(db => db.all("SELECT id FROM chain_runs WHERE state='succeeded'"))).toHaveLength(2)
  })
  expect(first.ctx.playbooks.read(work.id).characterSync?.[0]?.state).toBe('pending')
  first.database.transaction(db => { db.exec('DROP TRIGGER stop_character_write') })
  await first.close()
  const next = await openHostInstance(state)
  await vi.waitFor(() => {
    expect(next.ctx.playbooks.read(work.id).characters).toMatchObject([{ name: '阿海', goal: '渡河' }])
  })
  expect(next.stream).not.toHaveBeenCalled()
})

const characterReply = (name = '阿海', quote = '阿海提灯走上栈桥。') =>
  '- ' + JSON.stringify({ name, goal: '渡河', personality: '', relationships: '', address: '', quote })

async function readyToAdopt(draft?: string) {
  const fixture = await openWritingStep(1)
  const { first, ownerA, agent, step, work } = fixture
  if (draft) fixture.state.llmReply.current = draft
  const quote = await first.invoke<Quote>(ownerA, 'estimate', { step })
  const run = await first.invoke<RunView>(ownerA, 'run', { step, quoteId: quote.id, requestId: uuidv7() })
  await first.waitForWriting(run, agent.id)
  const adopt = () => first.invoke<ScriptView>(ownerA, 'decide', {
    edit: { scriptId: work.id, expectedRevision: work.revision }, runId: run.id, action: 'adopt',
  })
  const read = () => first.ctx.playbooks.read(work.id)
  const retry = () => first.ctx.playbooks.update({ scriptId: work.id, expectedRevision: read().revision }, {
    kind: 'retryCharacters', checkpointId: read().characterSync![0]!.checkpointId,
  })
  return { ...fixture, read, adopt, retry }
}

it.each([false, true])('直接生成 %s 时先免费读取人物表，确认手改的普通正文按作品模型整理', async direct => {
  const { first, ownerA, agent, adopt, read, step } = await readyToAdopt(tableDraft)
  first.ctx.huaPolicy.setDirect(agent.session, direct)
  const adopted = await adopt()
  expect(adopted.characters).toMatchObject([{ name: '阿海', goal: '渡河' }])
  expect(adopted.characterSync).toBeUndefined()
  expect(first.stream).toHaveBeenCalledOnce()
  const { documentId } = adopted.checkpoints[0]!
  const quote = '小林打算渡河。'
  first.ctx.documents.save(documentId, quote, { author: 'person', expectedVersion: 1 })
  first.stream.mockImplementationOnce(async function* () { yield* textResponse(characterReply('小林', quote)) })
  await first.invoke(ownerA, 'amend', {
    step: { ...step, expectedRevision: adopted.revision }, draft: { documentId, version: 2 },
  })
  await vi.waitFor(() => { expect(read().characters).toMatchObject([{ name: '阿海' }, { name: '小林', goal: '渡河' }]) })
  expect(first.stream).toHaveBeenCalledTimes(2)
})

it('默认询问下采用无表正文，作品对话模型整理人物且计入写作用量', async () => {
  const { first, agent, read, adopt } = await readyToAdopt()
  expect(first.ctx.huaPolicy.direct(agent.session)).toBe(false)
  const approval = vi.spyOn(first.ctx.approval, 'request')
  first.stream.mockImplementationOnce(async function* () { yield* textResponse(characterReply()) })
  await adopt()
  await vi.waitFor(() => { expect(read().characters).toMatchObject([{ name: '阿海', goal: '渡河' }]) })
  expect(approval).not.toHaveBeenCalled()
  expect(first.database.read(db => db.all("SELECT session_id FROM usage_records WHERE call_ref GLOB 'chain:*'")))
    .toEqual([{ session_id: agent.id }, { session_id: agent.id }])
})

it.each(['budget_exceeded', 'model_unavailable', 'not_started'])('未整理时保留采用稿并报告 %s，只有本作品能重试', async reason => {
  const { first, scope, agent, read, adopt, retry, work } = await readyToAdopt()
  const { ctx } = first
  const release = ctx.huaUsage.registerReservations((_db, id) => reason === 'budget_exceeded' && id === agent.id
    ? [{ tool: 'chain_run', amount: 1, currency: 'CNY' }] : [])
  if (reason === 'model_unavailable') agent.model.select({ provider: ROUTE.provider, model: 'missing' })
  if (reason === 'not_started') vi.spyOn(ctx.jobs, 'start').mockImplementationOnce(() => { throw new Error('JOB_LIMIT_REACHED') })
  await adopt()
  await vi.waitFor(() => { expect(read().characterSync).toMatchObject([{ state: 'failed', reason }]) })
  expect(read().finalDrafts).toHaveLength(1)
  release()
  agent.model.select(ROUTE)
  const other = await first.openSession(playbooks.writingSessionId(brandString<playbooks.ScriptId>(uuidv7())))
  const asAgent = (owner: typeof agent) => playbooks.runWithPlaybookToolInvocation({
    author: { author: 'agent', sessionId: owner.id, callId: ToolCallId('retry') }, owner, scope, approved: () => false,
  }, retry)
  const revision = read().revision
  expect(() => asAgent(other)).toThrow('HUA_PLY_NOT_FOUND')
  expect(read().revision).toBe(revision)
  expect(first.stream).toHaveBeenCalledOnce()
  const usageRows = () => first.database.read(db => db.all("SELECT session_id FROM usage_records WHERE call_ref GLOB 'chain:*'"))
  expect(usageRows()).toEqual([{ session_id: agent.id }])
  first.stream.mockImplementationOnce(async function* () { yield* textResponse(characterReply()) })
  asAgent(agent)
  await vi.waitFor(() => { expect(read().characters).toMatchObject([{ name: '阿海' }]) })
  expect(usageRows()).toEqual([{ session_id: agent.id }, { session_id: agent.id }])
  expect(first.database.read(db => db.get(`SELECT json_extract(input_json,'$.initiator.callId') AS call_id
    FROM chain_runs WHERE idempotency_key LIKE 'ply:characters:%' AND state='succeeded' AND session_id=?`,
  [playbooks.writingSessionId(work.id)]))).toEqual({ call_id: 'retry' })
})

const outline = brandString<StepId>('outline')

function twoStepMethod(): MethodDefinition {
  const stage = METHOD_DEF.stages[0]!
  return {
    ...METHOD_DEF, stages: [{
      ...stage, episodic: { batchSize: 1, resumeStep: outline, continuity: 0 },
      steps: [{ ...stage.steps[0]!, id: outline, title: '提纲' }, ...stage.steps],
    }],
  }
}

it('连写逐步估价与实际派发都遵循各集的选择，清空后新增人物只进入未改步骤', async () => {
  const { state, first, ownerA, work } = await openWritingStep(3, undefined, 2, twoStepMethod())
  state.llmReply.current = tableDraft
  const { playbooks: service, playbookChains } = first.ctx
  const edit = (change: playbooks.ScriptChange) =>
    service.update({ scriptId: work.id, expectedRevision: service.read(work.id).revision }, change)
  const card = edit({ kind: 'addCharacter', profile: { name: '林澈', goal: '寻找灯塔' } }).characters![0]!
  edit({ kind: 'selectCharacters', position: { stageId, stepId, episode: 1 }, ids: [] })
  edit({ kind: 'selectCharacters', position: { stageId, stepId: outline, episode: 2 }, ids: [card.id] })
  const added = edit({ kind: 'addCharacter', profile: { name: '阿明', goal: '修复旧船' } })
  const request = { scriptId: work.id, expectedRevision: added.revision, stageId, toEpisode: 2 }
  const estimate = vi.spyOn(playbookChains, 'estimate')
  const quote = await first.invoke<playbooks.AutoWriteQuote>(ownerA, 'estimateAutoWrite', { request })
  const goals = (value: unknown) => ['寻找灯塔', '修复旧船'].filter(goal => JSON.stringify(value).includes(goal))
  const expected = [['寻找灯塔', '修复旧船'], [], ['寻找灯塔'], ['寻找灯塔', '修复旧船']]
  expect(estimate.mock.calls.map(([input]) => goals(input.intent))).toEqual(expected)
  await first.invoke(ownerA, 'startAutoWrite', { request, quoteId: quote.id, requestId: uuidv7() })
  await vi.waitFor(() => { expect(service.read(work.id).finalDrafts).toHaveLength(2) }, { timeout: 5000 })
  expect(first.adapter.requests.map(input => goals(input.messages))).toEqual(expected)
})

it('连写跨步骤和集时只派发最后一份采用稿的整理，早先的表格也不回写', async () => {
  const { state, first, ownerA, work, agent } = await openWritingStep(3, undefined, 2, twoStepMethod())
  const latest = '小林要渡河。'
  let beforeDispatch: string | undefined
  const prepare = first.ctx.playbookChains.prepareModel.bind(first.ctx.playbookChains)
  vi.spyOn(first.ctx.playbookChains, 'prepareModel').mockImplementation(async (...args) => {
    if (first.stream.mock.calls.length === 4 && !beforeDispatch) beforeDispatch = first.database.backup()
    await prepare(...args)
  })
  for (const text of [tableDraft, '小江看水。', '阿海等船。', latest, characterReply('小林', latest)]) {
    first.stream.mockImplementationOnce(async function* () { yield* textResponse(text) })
  }
  const request = { scriptId: work.id, expectedRevision: work.revision, stageId, toEpisode: 2 }
  const quote = await first.invoke<playbooks.AutoWriteQuote>(ownerA, 'estimateAutoWrite', { request })
  await first.invoke(ownerA, 'startAutoWrite', { request, quoteId: quote.id, requestId: uuidv7() })
  const read = () => first.ctx.playbooks.read(work.id)
  await vi.waitFor(() => { expect(read().characters).toMatchObject([{ name: '小林', goal: '渡河' }]) }, { timeout: 5000 })
  expect(first.database.read(db => db.all('SELECT id FROM script_checkpoints WHERE script_id=?', [work.id]))).toHaveLength(4)
  const last = first.ctx.playbooks.read(work.id, { stageId, stepId, episode: 2 }).checkpoints[0]!
  expect(read().characters![0]!.sources.goal).toMatchObject({ documentId: last.documentId, version: last.version })
  expect(first.stream).toHaveBeenCalledTimes(5)
  expect(first.database.read(db => db.all("SELECT id FROM chain_runs WHERE idempotency_key LIKE 'ply:characters:%'"))).toHaveLength(1)
  if (!beforeDispatch) throw new Error('未取得派发前快照')
  await first.close()
  await copyFile(beforeDispatch, state.dbPath)
  await rm(beforeDispatch)
  state.llmReply.current = characterReply('小林', latest)
  const next = await openHostInstance(state, agent.id)
  await vi.waitFor(() => {
    expect(next.ctx.playbooks.read(work.id).characters).toMatchObject([{ name: '小林', sources: { goal: { documentId: last.documentId } } }])
  })
  expect(next.stream).toHaveBeenCalledOnce()
})

function pauseExtraction(first: Awaited<ReturnType<typeof openHostInstance>>, reply: string) {
  const started = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  first.stream.mockImplementationOnce(async function* () {
    started.resolve(undefined)
    await finish.promise
    yield* textResponse(reply)
  })
  return { started: started.promise, finish: () => { finish.resolve(undefined) } }
}

it('整理中删除人物，失败后重试仍排除该名和曾用名', async () => {
  const { first, read, adopt, retry, work } = await readyToAdopt('阿海提灯。海哥等船。')
  const { started, finish } = pauseExtraction(first, '无效结果')
  await adopt()
  await started
  const change = (action: playbooks.ScriptChange) =>
    first.ctx.playbooks.update({ scriptId: work.id, expectedRevision: read().revision }, action)
  try {
    const id = change({ kind: 'addCharacter', profile: { name: '海哥' } }).characters![0]!.id
    change({ kind: 'editCharacter', id, patch: { name: '阿海' } })
    change({ kind: 'deleteCharacter', id })
  } finally {
    finish()
  }
  await vi.waitFor(() => { expect(read().characterSync).toMatchObject([{ state: 'failed' }]) })
  first.stream.mockImplementationOnce(async function* () {
    yield* textResponse([characterReply('阿海', '阿海提灯。'), characterReply('海哥', '海哥等船。')].join('\n'))
  })
  retry()
  await vi.waitFor(() => { expect(read().characterSync).toBeUndefined() })
  expect(read().characters).toEqual([])
  expect(first.stream).toHaveBeenCalledTimes(3)
})

it('旧整理派发后又采用手改稿，迟到的原稿结果不能写入新稿', async () => {
  const { first, ownerA, step, read, adopt } = await readyToAdopt()
  const { started, finish } = pauseExtraction(first, characterReply())
  const adopted = await adopt()
  await started
  try {
    const { documentId } = adopted.checkpoints[0]!
    first.ctx.documents.save(documentId, '姓名：小林\n目标：等船', { author: 'person', expectedVersion: 1 })
    await first.invoke(ownerA, 'amend', {
      step: { ...step, expectedRevision: read().revision }, draft: { documentId, version: 2 },
    })
  } finally {
    finish()
  }
  await vi.waitFor(() => {
    expect(first.database.read(db => db.all("SELECT id FROM chain_runs WHERE state='succeeded'"))).toHaveLength(2)
  })
  expect(read().characters).toMatchObject([{ name: '小林', goal: '等船' }])
  expect(read().characterSync).toBeUndefined()
})

it.each([
  ['阿海', '阿海提灯。小林决定去码头。', '小林决定去码头。'],
  ['阿海', '阿海提灯。小林决定去码头。', '阿海提灯。小林决定去码头。'],
  ['Ann', 'Ann waits. Anna heads for the pier.', 'Anna heads for the pier.'],
])('引文只支持另一人物时不写入 %s 的设定或差异', async (name, draft, quote) => {
  const { first, read, adopt } = await readyToAdopt(draft)
  first.stream.mockImplementationOnce(async function* () { yield* textResponse(characterReply(name, quote)) })
  await adopt()
  await vi.waitFor(() => { expect(read().characterSync).toMatchObject([{ state: 'failed', reason: 'invalid_result' }]) })
  expect(read().characters).toEqual([])
})

it('派发后的整理在响应前中断，恢复时标出结果未知且拒绝重试', async () => {
  const { first, state, work, adopt } = await readyToAdopt()
  const { started, finish } = pauseExtraction(first, characterReply())
  await adopt()
  await started
  const snapshot = first.database.backup()
  finish()
  await vi.waitFor(() => { expect(first.ctx.playbooks.read(work.id).characterSync).toBeUndefined() })
  await first.close()
  await copyFile(snapshot, state.dbPath)
  await rm(snapshot)
  const next = await openHostInstance(state)
  const view = next.ctx.playbooks.read(work.id)
  expect(view.characterSync).toMatchObject([{ state: 'unknown', reason: 'outcome_unknown' }])
  expect(() => next.ctx.playbooks.update({ scriptId: work.id, expectedRevision: view.revision }, {
    kind: 'retryCharacters', checkpointId: view.characterSync![0]!.checkpointId,
  })).toThrow('HUA_PLY_REQUEST_CONFLICT')
  expect(next.stream).not.toHaveBeenCalled()
})
