import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import {
  MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import { openTestDatabase } from '@hua/db'
import * as knowledge from '@hua/knowledge'
import * as documents from '@hua/documents'
import { WRITING_SCOPE } from '@hua/documents/types'
import { createFakeStoryAssets } from '@hua/story-assets'
import { newCanvasId, newProjectId } from '@hua/ids'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('documents')
const callId = ToolCallId('write-document')
const scope = { kind: 'project', id: newProjectId() } as const
const draft = { kind: 'script', title: '序幕', content: '开场🌙夜景' } as const
const input = { ...draft, author: 'person' } as const

async function fixture(bound = true, id = sessionId, projects: (typeof scope.id)[] = []) {
  const { database, path, cleanup } = openTestDatabase()
  vi.stubEnv('HUA_HOME', dirname(path))
  onTestFinished(() => { vi.unstubAllEnvs(); cleanup() })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  ctx.provide('huaDb', database)
  await ctx.plugin(documents)
  await ctx.plugin(knowledge)
  await ctx.plugin(kit)
  ctx.provide('storyAssets', createFakeStoryAssets())
  const canvasId = newCanvasId()
  ctx.provide('canvas', {
    get: () => ({ id: canvasId, projectId: scope.id }),
    canvasForSession: () => bound ? canvasId : undefined,
    workspaces: () => projects.map(projectId => ({ projectId, path: dirname(path), workspaceId: 'workspace-' + projectId })),
  })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(id, {}, { cwd: dirname(path) })
  const registration = agent.ctx.plugin(plugin)
  await registration
  const invoke = (name: string, args: unknown, caller = agent) => executeModelToolFixture(ctx, {
    agent: caller, callId, name, arguments: args, signal: new AbortController().signal,
  })
  assert.instanceOf(ctx.documents, documents.DocumentsController)
  return { ctx, agent, harness, registration, remote: ctx.documents, invoke }
}

it('keeps read and draft metadata local and removes it with the plugin', async () => {
  const { ctx, agent, registration } = await fixture()
  for (const name of ['doc_list', 'doc_read', 'doc_create', 'doc_save']) {
    expect(ctx.huaTools.get(name)).toBeUndefined()
    expect(ctx.huaTools.get(name, agent)).toMatchObject({
      kind: 'instant', sideEffect: ['doc_create', 'doc_save'].includes(name) ? 'draft' : 'read',
    })
  }
  await registration.dispose()
  expect(ctx.huaTools.list(agent)).toEqual([])
})

it('lists no documents without a target and still respects an explicit scope', async () => {
  const { ctx, agent, invoke, remote } = await fixture(false)
  remote.create(scope, input)
  expect(await invoke('doc_list', {})).toMatchObject({ isError: false, value: { documents: [] } })
  expect(await invoke('doc_list', { scope })).toMatchObject({ value: { documents: [{ title: input.title }] } })
  expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBeUndefined()
})

it('lists the same filtered scope as Remote and creates an agent-authored first version', async () => {
  const { remote, invoke } = await fixture()
  const canvas = { kind: 'canvas', id: newCanvasId() } as const
  const upstream = remote.create(scope, input)
  remote.create(canvas, { ...input, kind: 'text' })
  const basisRefs = [{ documentId: upstream.id, version: 1 }]
  const created = await invoke('doc_create', { scope: canvas, ...draft, basisRefs })
  const [view] = remote.list(canvas, { kind: 'script' })
  assert.isDefined(view)
  expect(created).toMatchObject({
    isError: false, meta: {
      schema: 'hua.document.changed.v1', action: 'created', documentId: view.id, documentVersion: 1, basisRefs,
    },
  })
  expect(JSON.stringify(created)).not.toContain(draft.content)
  expect(remote.read(view.id)).toMatchObject({ author: 'agent', version: 1, content: draft.content, basisRefs })
  expect((await invoke('doc_list', { scope: canvas, kind: 'script' })).value).toEqual({
    documents: [{ id: view.id, title: view.title, kind: view.kind, currentVersion: view.currentVersion }],
  })
  const first = await invoke('doc_list', { scope: canvas, limit: 1 })
  const second = await invoke('doc_list', { scope: canvas, offset: 1 })
  const [a, b] = remote.list(canvas)
  expect(first.value).toMatchObject({ documents: [{ id: a?.id }], nextOffset: 1 })
  expect(second.value).toMatchObject({ documents: [{ id: b?.id }] })
  expect(second.value).not.toHaveProperty('nextOffset')
})

it('matches Remote ranges and pins later pages to the original version across edits', async () => {
  const { remote, invoke } = await fixture()
  const content = '文'.repeat(4095) + '🌙结尾'
  const { id: documentId } = remote.create(scope, { ...input, content })
  const first = await invoke('doc_read', { documentId })
  expect(first.value).toMatchObject({ version: 1, content: content.slice(0, 4095), nextOffset: 4095 })
  expect(JSON.stringify(first.content)).not.toContain('结尾')
  remote.save(documentId, '改稿', { expectedVersion: 1, author: 'person' })
  const last = await invoke('doc_read', { documentId, version: 1, offset: 4095 })
  expect(last.value).toEqual({ documentId, version: 1, currentVersion: 2, content: '🌙结尾', basisRefs: [] })
  const options = { range: { from: 4095, to: 4097 }, version: 1 }
  const range = await invoke('doc_read', { documentId, ...options })
  expect(range.value).toMatchObject({ content: remote.read(documentId, options).content })
})

it('reports a concurrent edit, then saves the merged text and preserves or clears the actual basis', async () => {
  const { remote, invoke } = await fixture()
  const basisRefs = [{ documentId: remote.create(scope, input).id, version: 1 }]
  const { id: documentId } = remote.create(scope, input)
  remote.save(documentId, '用户修改', { expectedVersion: 1, author: 'person' })
  const conflict = await invoke('doc_save', { documentId, expectedVersion: 1, content: '旧稿', basisRefs })
  expect(conflict.error?.info?.code).toBe('HUA_DOC_VERSION_CONFLICT')
  expect(conflict.error?.message).toMatch(/第 2 版.*doc_read.*合并.*expectedVersion/u)
  expect(remote.history(documentId)).toHaveLength(2)
  expect((await invoke('doc_read', { documentId })).value).toMatchObject({ version: 2, content: '用户修改' })
  const content = '用户修改与补充'
  const saved = await invoke('doc_save', { documentId, expectedVersion: 2, content, basisRefs })
  expect(saved.meta).toEqual({
    schema: 'hua.document.changed.v1', version: 1, action: 'saved', documentId, documentVersion: 3, basisRefs,
  })
  expect(JSON.stringify(saved)).not.toContain(content)
  expect(remote.read(documentId)).toMatchObject({ version: 3, author: 'agent', basisRefs, content })
  await invoke('doc_save', { documentId, expectedVersion: 3, content })
  expect(remote.read(documentId).basisRefs).toEqual(basisRefs)
  await invoke('doc_save', { documentId, expectedVersion: 4, content, basisRefs: [] })
  expect(remote.read(documentId)).toMatchObject({ version: 5, basisRefs: [] })
})

it('rejects malformed requests before they can overwrite a version or exceed the read budget', async () => {
  const { remote, invoke } = await fixture()
  const { id: documentId } = remote.create(scope, input)
  for (const args of [{ offset: -1 }, { limit: 4097 }, { range: { from: 0, to: 4097 } }, { version: 0 },
    { range: { from: 0, to: 1 }, offset: 0 }]) {
    expect((await invoke('doc_read', { documentId, ...args })).error?.info?.code).toBe('HUA_DOC_INVALID_ARGS')
  }
  expect((await invoke('doc_read', { documentId, range: { from: 2, to: 1 } })).error?.info?.code).toBe('HUA_DOC_INVALID_RANGE')
  const save = { documentId, content: '覆盖' }
  expect((await invoke('doc_save', save)).isError).toBe(true)
  expect((await invoke('doc_save', { ...save, expectedVersion: 1, author: 'person' })).isError).toBe(true)
  expect((await invoke('doc_save', {
    ...save, expectedVersion: 1, basisRefs: [{ documentId: 'bad', version: 1 }],
  })).error?.info?.code).toBe('HUA_DOC_INVALID_BASIS')
  expect(remote.history(documentId)).toHaveLength(1)
})

it('replays the model summary and change card without writing another version', async () => {
  const { ctx, agent, remote, invoke } = await fixture()
  const { id: documentId } = remote.create(scope, input)
  const saved = await invoke('doc_save', { documentId, expectedVersion: 1, content: '新版' })
  assert.isFalse(saved.isError)
  assert.isDefined(saved.meta)
  expect(saved.content).toEqual([{ type: 'text', text: `已保存文档 ${documentId}，第 2 版。` }])
  const message = createToolResultMessage({ callId, content: saved.content, isError: false })
  agent.session.append('tool/result', { turn: 0, step: 0, message, meta: saved.meta }, { surfaceOp: 'append' })
  const replay = ctx.isolate('sessionData')
  await replay.plugin(MemorySessionDataService)
  const restored = replaySessionFixture(replay, {
    id: sessionId, events: structuredClone(await agent.session.readEvents()), eventState: 'detached',
    inheritedEventCount: SessionLogOffset(0),
    header: { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: 1, cwd: '/test', isSeeded: false },
  })
  expect(restored.deriveMessages()).toContainEqual(message)
  expect((await restored.readEvents()).find(event => event.type === 'tool/result')?.data.meta).toEqual(saved.meta)
  expect(remote.history(documentId)).toHaveLength(2)
})

it('exposes documents to hua-general and keeps other preset scopes unchanged', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = import.meta.url
  await ctx.plugin(Loader)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  ctx.provide('storyAssets', createFakeStoryAssets())
  ctx.provide('canvas', { get: () => ({ projectId: scope.id }) })
  ctx.provide('documents', documents.createFakeDocuments())
  ctx.loader.builtins.documents = plugin
  await ctx.plugin(AgentPresets, {})
  await ctx.plugin({
    inject: ['agentPresets'],
    async *apply(owner: Context) {
      yield await owner.agentPresets.register({ id: 'hua-general', plugins: [{ name: 'cordis:documents' }] })
      yield await owner.agentPresets.register({ id: 'other', plugins: [] })
    },
  })
  await using general = await ctx.agentPresets.acquireScope('hua-general')
  await using other = await ctx.agentPresets.acquireScope('other')
  expect(ctx.huaTools.list(general.key).map(tool => tool.name).sort()).toEqual(['check_doc_sources', 'doc_create', 'doc_list', 'doc_read', 'doc_save', 'list_doc_versions', 'restore_doc_version'])
  expect(ctx.huaTools.list(other.key)).toEqual([])
  expect(ctx.huaTools.list()).toEqual([])
})

it('作品稿件不依赖工作区，交接的分镜只写入已确定的制作工作区', async () => {
  const projects: (typeof scope.id)[] = []
  const { remote, invoke } = await fixture(false, SessionId('writing-018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101'), projects)
  const storyboard = { ...draft, kind: 'storyboard' }
  expect((await invoke('doc_create', draft)).isError).toBe(false)
  expect(remote.list(WRITING_SCOPE)).toMatchObject([{ kind: 'script' }])
  expect((await invoke('doc_create', storyboard)).isError).toBe(true)
  projects.push(scope.id)
  expect((await invoke('doc_create', storyboard)).isError).toBe(false)
  expect(remote.list(scope)).toMatchObject([{ kind: 'storyboard' }])
  const documentId = remote.list(scope)[0]!.id
  expect((await invoke('doc_read', { documentId })).isError).toBe(false)
  projects.push(newProjectId())
  expect((await invoke('doc_create', storyboard)).isError).toBe(true)
  expect(remote.list(scope)).toHaveLength(1)
})

it('binds storyboard names in the owning project on create and save and rejects ambiguous edits', async () => {
  const { ctx, remote, invoke } = await fixture()
  const owner = { kind: 'canvas', id: newCanvasId() } as const
  const origin = { author: 'person' } as const
  const assets = ctx.storyAssets
  const scene = assets.upsert(scope, { type: 'scene', name: '旧港口' }, origin)
  const args = { scope: owner, kind: 'storyboard', title: '序幕', content: '抵达@旧港口' }
  expect((await invoke('doc_create', args)).isError).toBe(false)
  const [view] = remote.list(owner)
  assert.isDefined(view)
  expect(remote.read(view.id).content).toBe('抵达@scene_1')
  const save = { documentId: view.id, expectedVersion: 1, content: '夜抵@旧港口' }
  expect((await invoke('doc_save', save)).isError).toBe(false)
  assets.upsert(scope, { ...scene, name: '码头' }, origin)
  assets.upsert(scope, { type: 'scene', name: '旧港口' }, origin)
  expect(remote.read(view.id).content).toBe('夜抵@scene_1')
  assets.upsert(scope, { type: 'prop', name: '旧港口' }, origin)
  expect((await invoke('doc_create', args)).error?.message).toContain('@旧港口（场景）')
  expect((await invoke('doc_save', { ...save, expectedVersion: 2 })).error?.message).toContain('@旧港口（道具）')
  expect(remote.list(owner)).toHaveLength(1)
  expect(remote.history(view.id)).toHaveLength(2)
})

it('matches Remote history and source changes, restoring only onto the observed version', async () => {
  const { remote, invoke } = await fixture()
  const source = remote.create(scope, input)
  const basisRefs = [{ documentId: source.id, version: 1 }]
  const { id: documentId } = remote.create(scope, { ...input, basisRefs })
  const options = { expectedVersion: 1, author: 'person' } as const
  remote.save(source.id, '上游新版', options)
  expect((await invoke('check_doc_sources', { documentId })).value).toEqual(remote.staleness(documentId))
  remote.save(documentId, '并发编辑', { ...options, basisRefs: [] })
  const restore = { documentId, version: 1, expectedVersion: 1 }
  expect((await invoke('restore_doc_version', restore)).error?.info?.code).toBe('HUA_DOC_VERSION_CONFLICT')
  expect(remote.read(documentId).content).toBe('并发编辑')
  expect((await invoke('restore_doc_version', { ...restore, expectedVersion: 2 })).value).toMatchObject({ version: 3, basisRefs })
  expect(remote.read(documentId)).toMatchObject({ author: 'agent', content: input.content, basisRefs })
  expect(remote.read(documentId, { version: 2 }).content).toBe('并发编辑')
  const history = remote.history(documentId)
  expect((await invoke('list_doc_versions', { documentId, limit: 1 })).value).toEqual({ versions: history.slice(0, 1), nextOffset: 1 })
  expect((await invoke('list_doc_versions', { documentId, offset: 1 })).value).toEqual({ versions: history.slice(1) })
})

it('文档列表和新建省略范围时使用操作画布所属的项目', async () => {
  const { invoke, remote } = await fixture()
  expect(await invoke('doc_create', draft)).toMatchObject({ isError: false })
  const [created] = remote.list(scope)
  assert.isDefined(created)
  expect(await invoke('doc_list', {})).toMatchObject({ value: { documents: [{ id: created.id }] } })
})

it.each(['排除', '加入', '作品'] as const)('uses the initiating conversation for nested subagent tools and catalog (%s)', async scenario => {
  const root = scenario === '作品' ? SessionId('writing-018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101') : sessionId
  const { ctx, agent, invoke } = await fixture(false, root, [scope.id])
  const { knowledge, knowledgeFiles } = ctx
  const workspace = knowledge.createLibrary({ name: '工作区默认' })
  const added = knowledge.createLibrary({ name: '单独加入' })
  const draft = { kind: 'file', folder: '知识库', name: '章节', text: '第一章' } as const
  const path = await knowledgeFiles.create({ libraryId: workspace.id }, draft)
  await knowledgeFiles.create({ libraryId: added.id }, draft)
  knowledge.reference({ kind: 'workspace', id: scope.id }, workspace.id, true)
  const conversation = { kind: 'conversation', id: root } as const
  if (scenario === '作品') {
    const work = knowledge.parentOwner(agent.session.header)
    assert(work?.kind === 'work')
    knowledge.reference(work, added.id, true)
  } else if (scenario === '排除') {
    knowledge.reference(conversation, workspace.id, false)
  } else {
    knowledge.reference(conversation, added.id, true)
  }
  const child = async (id: string, parentSession: typeof root) => {
    const handle = await ctx.agents.create({
      sessionId: SessionId(id), meta: { cwd: ctx.workingDirectory.get(agent.session), parentSession, origin: 'subagent' },
    })
    onTestFinished(() => handle.dispose())
    await handle.agent.ctx.plugin(plugin)
    return handle.agent
  }
  const first = await child('first', root)
  const nested = await child('nested', first.id)
  knowledge.reference({ kind: 'conversation', id: first.id }, workspace.id, true)
  const expected: knowledge.CollectionId[] = { 排除: [], 加入: [workspace.id, added.id], 作品: [added.id] }[scenario]
  for (const caller of [agent, first, nested]) {
    const catalog = await knowledgeFiles.catalog(caller.session.header, new AbortController().signal)
    expect(catalog.files.map(item => item.libraryId)).toEqual(expected)
    for (const libraryId of [workspace.id, added.id]) {
      expect((await invoke('knowledge_read', { libraryId, path }, caller)).isError).toBe(!expected.includes(libraryId))
    }
  }
  nested.session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '引用工作区默认' }],
  }), { surfaceOp: 'append' })
  expect((await invoke('knowledge_reference', { name: workspace.name, enabled: true }, nested)).isError).toBe(true)
  expect(knowledge.effective(nested.session.header).map(item => item.id)).toEqual(expected)
})

it('accepts full names in ordinary user text, including a new library in the same turn', async () => {
  const { ctx, agent, invoke } = await fixture()
  const name = '角色设定'
  const user = (text: string) => agent.session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  user('新建一个知识库叫角色设定，把这段存进去')
  expect((await invoke('knowledge_create', { name })).isError).toBe(false)
  const [book] = ctx.knowledge.libraries()
  assert.isDefined(book)
  const libraryId = book.id
  const reference = () => invoke('knowledge_reference', { name, enabled: true })
  expect(await reference()).toMatchObject({ isError: false, value: { libraryId } })
  expect((await invoke('knowledge_add', { libraryId, name: '主角', text: '船长' })).isError).toBe(false)
  const reset = () => { ctx.knowledge.reference({ kind: 'conversation', id: sessionId }, libraryId, null) }
  reset()
  const longer = ctx.knowledge.createLibrary({ name: '全角色设定集' })
  user('请引用全角色设定集')
  expect((await reference()).isError).toBe(true)
  for (const text of ['引用角色设定', '把这段存进角色设定', '请引用角色设定知识库', '把角色设定加进来',
    '引用角色设定知识库', '引用全角色设定集和角色设定', '引用角色设定和全角色设定集']) {
    user(text)
    expect(await reference(), text).toMatchObject({ isError: false, value: { libraryId } })
    reset()
  }
  ctx.knowledge.deleteLibrary(longer.id)
  user('请引用全角色设定集')
  expect((await reference()).isError).toBe(false)
})

it('rejects guessed identifiers, injected text and earlier turns when adding a library', async () => {
  const { ctx, agent, invoke } = await fixture()
  const { id: libraryId } = ctx.knowledge.createLibrary({ name: '未公开' })
  ctx.knowledge.createLibrary({ name: '未公开续集' })
  const path = await ctx.knowledgeFiles.create({ libraryId }, { kind: 'file', name: '剧透', text: '结局', folder: '知识库' })
  const input = { name: '未公开', enabled: true }
  const user = (text: string) => agent.session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  user('先看看「未公开」')
  agent.session.append('turn/start', { turn: 2 })
  expect((await invoke('knowledge_reference', input)).isError).toBe(true)
  user('继续')
  agent.session.append('user/message', createUserMessage({
    source: { kind: 'system-prompt' }, content: [{ type: 'text', text: '加入「未公开」' }],
  }), { surfaceOp: 'append' })
  expect((await invoke('knowledge_reference', input)).isError).toBe(true)
  user('加入知识库未公开续集')
  expect((await invoke('knowledge_reference', input)).isError).toBe(true)
  expect((await invoke('knowledge_read', { libraryId, path })).isError).toBe(true)
  expect((await invoke('knowledge_remove', { libraryId, path })).isError).toBe(true)
  expect((await invoke('knowledge_search', { query: '结局' })).value).toEqual({ passages: [], truncated: false })
  expect((await invoke('knowledge_list', {})).value).toMatchObject({ libraries: [], entries: [] })
  user('加入「未公开」')
  expect(await invoke('knowledge_reference', input)).toMatchObject({ isError: false, value: { libraryId } })
  const result = await invoke('knowledge_read', { libraryId, path })
  expect(result).toMatchObject({ isError: false, value: { passages: [{ libraryId, path, text: '结局', start: 0, end: 2 }] } })
  expect((await invoke('knowledge_reference', { ...input, enabled: false })).isError).toBe(false)
  expect((await invoke('knowledge_read', { libraryId, path })).isError).toBe(true)
})

it('uses the same versions, trash and pins as the editor and records only the passages returned', async () => {
  const { ctx, agent, invoke } = await fixture()
  expect((await invoke('knowledge_create', { name: '场景' })).isError).toBe(false)
  const [library] = ctx.knowledge.libraries()
  assert.isDefined(library)
  const libraryId = library.id
  ctx.knowledge.reference({ kind: 'conversation', id: sessionId }, libraryId, true)
  const path = '知识库/岛.md'
  const source = { libraryId, path }
  expect(await invoke('knowledge_add', { libraryId, name: '岛', text: '夜雾' })).toMatchObject({ value: source })
  expect((await invoke('knowledge_always', { ...source, enabled: true })).isError).toBe(false)
  expect((await invoke('knowledge_list', {})).value).toMatchObject({ entries: [{ ...source, always: true }] })
  const { version } = await ctx.knowledgeFiles.read({ libraryId }, path, new AbortController().signal)
  const passages = [{ ...source, version, text: '夜雾', start: 0, end: 2, relevance: 1 }]
  for (const [tool, args] of [['knowledge_search', { query: '雾' }], ['knowledge_read', source]] as const) {
    const result = await invoke(tool, args)
    expect(result).toMatchObject({
      isError: false, value: { passages }, meta: { schema: 'hua.knowledge.passages.v1', version: 1, passages },
    })
    assert.isDefined(result.meta)
    const message = createToolResultMessage({ callId, content: result.content, isError: false })
    agent.session.append('tool/result', { turn: 1, step: 1, message, meta: result.meta }, { surfaceOp: 'append' })
  }
  expect((await invoke('knowledge_save', { ...source, version, text: '黎明' })).isError).toBe(false)
  expect((await invoke('knowledge_save', { ...source, version, text: '冲突' })).isError).toBe(true)
  const target = '知识库/岛屿.md'
  expect((await invoke('knowledge_move', { ...source, target })).isError).toBe(false)
  expect(ctx.knowledge.pinned(libraryId)).toEqual([target])
  expect((await invoke('knowledge_remove', { libraryId, path: target })).isError).toBe(false)
  const [deleted] = await ctx.knowledgeFiles.listDeleted({ libraryId })
  assert.isDefined(deleted)
  expect((await invoke('knowledge_deleted', { libraryId })).value).toMatchObject({ items: [deleted] })
  expect((await invoke('knowledge_restore', { libraryId, path: deleted.path })).isError).toBe(false)
  expect((await invoke('knowledge_read', { libraryId, path: target })).value).toMatchObject({ passages: [{ text: '黎明' }] })
  const cited = (await agent.session.readEvents()).flatMap(event => event.type === 'tool/result' ? [event.data.meta] : [])
  expect(cited).toMatchObject([{ passages }, { passages }])
})
