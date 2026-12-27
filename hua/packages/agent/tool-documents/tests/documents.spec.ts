import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import {
  MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as freeChat from '@hua/free-chat'
import * as knowledge from '@hua/knowledge'
import * as presets from '@hua/prompt-presets'
import * as kit from '@hua/agent-kit'
import { openTestDatabase } from '@hua/db'
import * as documents from '@hua/documents'
import { createFakeStoryAssets } from '@hua/story-assets'
import { newCanvasId, newProjectId } from '@hua/ids'
import { assert, expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('documents')
const callId = ToolCallId('write-document')
const scope = { kind: 'project', id: newProjectId() } as const
const draft = { kind: 'script', title: '序幕', content: '开场🌙夜景' } as const
const input = { ...draft, author: 'person' } as const

async function fixture(bound = true) {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  ctx.provide('huaDb', database)
  await ctx.plugin(documents)
  await ctx.plugin(TokenMeter)
  await ctx.plugin(knowledge)
  await ctx.plugin(presets)
  await ctx.plugin(freeChat)
  await ctx.plugin(kit)
  ctx.provide('storyAssets', createFakeStoryAssets())
  const canvasId = newCanvasId()
  ctx.provide('canvas', { get: () => ({ id: canvasId, projectId: scope.id }), canvasForSession: () => bound ? canvasId : undefined })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  const registration = agent.ctx.plugin(plugin)
  await registration
  const invoke = (name: string, args: unknown) => executeModelToolFixture(ctx, {
    agent, callId, name, arguments: args, signal: new AbortController().signal,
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

it('shares collection identities and import limits and scopes selections to the calling session', async () => {
  const { ctx, invoke, harness } = await fixture(false)
  const other = await harness.create(SessionId('other'))
  expect(await invoke('list_collections', {})).toMatchObject({ value: [] })
  const name = '场景'
  const created = await invoke('create_collection', { name })
  const collection = ctx.knowledge.createCollection(name)
  expect(created).toMatchObject({ value: collection })
  expect(await invoke('list_collections', {})).toMatchObject({ value: [collection] })
  const collectionId = collection.id
  const entry = { collectionId, kind: 'file', name: '夜景.md', text: '远处的灯' } as const
  expect(await invoke('import_knowledge', entry)).toMatchObject({ value: { collectionId, status: 'created' } })
  expect(await invoke('import_knowledge', entry)).toMatchObject({ value: ctx.knowledge.importEntry(entry) })
  for (const patch of [{ name: '../夜景.md' }, { text: 'a'.repeat(65537) }]) {
    expect(await invoke('import_knowledge', { ...entry, ...patch })).toMatchObject({ isError: true })
  }
  expect(await invoke('select_collection', { collectionId })).toMatchObject({ value: { collectionId } })
  expect(await invoke('read_chat_binding', {})).toMatchObject({ value: ctx.freeChat.getBinding(sessionId) })
  expect(ctx.freeChat.getBinding(other.session.id).collectionId).toBeNull()
  expect(await invoke('select_collection', { collectionId: null })).toMatchObject({ value: { collectionId: null } })
})

it('keeps the rendered selection after editing and deleting a same-name user preset', async () => {
  const { ctx, invoke } = await fixture(false)
  const input = { name: '风格', category: '场景', template: '{{色调}}夜景' }
  const first = ctx.promptPresets.create(input)
  const created = await invoke('create_preset', input)
  const second = ctx.promptPresets.list(input.category).find(item => item.name === input.name && item.id !== first.id)
  assert.isDefined(second)
  expect(created).toMatchObject({ value: second })
  expect(await invoke('list_presets', { category: input.category })).toMatchObject({ value: ctx.promptPresets.list(input.category) })
  const { id } = second
  const collectionId = ctx.knowledge.createCollection('资料').id
  ctx.freeChat.setCollection(sessionId, collectionId)
  expect(await invoke('select_preset', { id, values: {} })).toMatchObject({ isError: true })
  const binding = { collectionId, preset: { id, text: '蓝色夜景' } }
  expect(await invoke('select_preset', { id, values: { 色调: '蓝色' } })).toMatchObject({ value: binding })
  const updated = await invoke('update_preset', { id, template: '日景' })
  expect(updated).toMatchObject({ value: { ...second, template: '日景', variables: [] } })
  expect(await invoke('delete_preset', { id })).toMatchObject({ value: { id } })
  expect(ctx.promptPresets.get(first.id)).toEqual(first)
  expect(ctx.freeChat.getBinding(sessionId)).toEqual(binding)
  expect(await invoke('select_preset', { id: null })).toMatchObject({ value: { collectionId, preset: null } })
})
