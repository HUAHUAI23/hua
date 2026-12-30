import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { extractReferences } from '@hua/contracts'
import { newProjectId } from '@hua/ids'
import { Config as MediaConfig } from '@hua/media-store'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { Store } from '../../../media/media-store/src/store.ts'
import { createStoryAssets } from '../../../content/story-assets/src/store.ts'
import { STORY_ASSET_MIGRATIONS } from '../../../content/story-assets/src/migrations.ts'
import { createDocumentsService, DOCUMENT_MIGRATIONS } from '../../../content/documents/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasRemoteController, CanvasServiceController, CanvasYjsProviderService, Config } from '../src/index.ts'

function setup() {
  const ctx = new Context()
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('huaDb', database)
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  database.registerMigrations('story_assets', STORY_ASSET_MIGRATIONS)
  database.registerMigrations('documents', DOCUMENT_MIGRATIONS)
  for (const entityType of ['story_asset', 'story_asset_variant', 'story_asset_image', 'document', 'document_version']) {
    database.registerBackupTable({ table: entityType + 's', entityType })
  }
  const assets = createStoryAssets(database, new Store(database, dirname(path), MediaConfig({})))
  return { ctx, database, assets }
}

it('普通会话在移除和重新登记目录后仍只列出本工作区的同名角色，未知会话没有候选', async () => {
  const { ctx, database, assets } = setup()
  const sessionId = SessionId('ordinary')
  const writing = SessionId('writing-018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101')
  const a = { id: WorkspaceId('a'), title: '甲', path: '/default-workspace', createdAt: '1', sessionIds: [] }
  const b = { id: WorkspaceId('b'), title: '乙', path: '/film', createdAt: '2', sessionIds: [sessionId] }
  let registrations = [a, b]
  ctx.provide('workspaceRegistry', { list: () => registrations })
  const header = { cwd: b.path }
  const closeSession = ctx.provide('sessions', { get: (id: SessionId) => id === sessionId || id === writing ? { header } : undefined })
  const provider = new CanvasYjsProviderService(database, Config({}))
  onTestFinished(() => { provider.dispose() })
  const canvas = new CanvasServiceController(ctx, provider)
  const remote = new CanvasRemoteController(ctx, Config({}))
  const [alpha, beta] = canvas.workspaces().map(({ projectId, title }) =>
    assets.upsert({ kind: 'project', id: projectId }, { type: 'character', name: '小雪', description: title }, { author: 'person' }))
  const candidates = async (id?: SessionId) => {
    const { currentProjectId } = await remote.list(id)
    if (!currentProjectId) return []
    return assets.list({ kind: 'project', id: currentProjectId }).map(asset => asset.id)
  }
  expect(await candidates()).toEqual([alpha!.id])
  expect(canvas.projectForSession(writing, b.path)).toBeUndefined()
  expect(await candidates(writing)).toEqual([])
  expect(await candidates(sessionId)).toEqual([beta!.id])
  registrations = [a]
  expect(await candidates(sessionId)).toEqual([beta!.id])
  registrations = [a, { ...b, id: WorkspaceId('c'), sessionIds: [] }]
  expect(await candidates(sessionId)).toEqual([beta!.id])
  closeSession()
  ctx.provide('sessionPersistence', { stat: async (id: SessionId) => id === sessionId ? { header } : undefined })
  expect(await candidates(sessionId)).toEqual([beta!.id])
  const unknown = SessionId('unknown')
  expect(await candidates(unknown)).toEqual([])
  await expect(remote.create({ title: '未知', sessionId: unknown })).rejects.toMatchObject({ code: 'HUA_CANVAS_OP_INVALID' })
  expect(canvas.list()).toEqual([])
  const created = await remote.create({ title: '分镜', sessionId })
  expect(created.projectId).toBe(canvas.projectForSession(sessionId, b.path))
})

it('先读旧画布再按主会话迁移，失败可重试，已加载的房间同步引用和序号，编辑后可重启', async () => {
  const { ctx, database, assets } = setup()
  const docs = createDocumentsService(ctx)
  const open = () => new CanvasYjsProviderService(database, { snapshotUpdateThreshold: 50, snapshotIdleMs: 1000, maxFrameBytes: 1048576, ackTimeoutMs: 1000 })
  const provider = open()
  const legacy = new CanvasServiceController(ctx, provider)
  const first = legacy.create({ title: '1' }).id
  const second = legacy.create({ title: '2' }).id
  const third = legacy.create({ title: '3' }).id
  database.transaction(db => db.run('UPDATE canvases SET created_at=1 WHERE id=?', [first]))
  const session = SessionId('third')
  legacy.bindSession(third, session)
  const resolveIds = (scope: Parameters<typeof assets.resolveRef>[0], text: string) =>
    extractReferences(text).map(({ refKey }) => assets.resolveRef(scope, refKey)?.assetId)
  const rows = [first, second, third].map(id => {
    const scope = { kind: 'canvas', id } as const
    const asset = assets.upsert(scope, { type: 'character', name: '小雪', description: id }, { author: 'person' })
    const text = `🎬 @${asset.refKey} 与 @char_${asset.refKey}，保留 @@${asset.refKey}。`
    const ids = resolveIds(scope, text)
    expect(ids).toEqual([asset.id, asset.id])
    const doc = docs.create(scope, { title: '分镜', content: text, kind: 'storyboard', author: 'person' })
    legacy.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: '文字', text } }], { author: 'person', clientId: 'test' })
    return { doc, id, ids, text }
  })
  provider.dispose()
  const a = { id: WorkspaceId('a'), title: '甲', path: '/default-workspace', createdAt: '1', sessionIds: [] }
  const b = { id: WorkspaceId('b'), title: '乙', path: '/film', createdAt: '2', sessionIds: [session] }
  let registrations = [b, a]
  const restarted = new Context()
  onTestFinished(() => restarted.fiber.dispose())
  restarted.provide('huaDb', database)
  restarted.provide('workspaceRegistry', { list: () => registrations })
  const reopened = open()
  onTestFinished(() => { reopened.dispose() })
  const canvas = new CanvasServiceController(restarted, reopened)
  const previous = canvas.read(second)
  expect(previous.seq).toBe(1)
  database.transaction(db => {
    db.exec(`CREATE TEMP TRIGGER reject_owner BEFORE UPDATE OF project_id ON canvases
      WHEN EXISTS(SELECT 1 FROM canvas_updates WHERE canvas_id=NEW.id AND seq=2)
      BEGIN SELECT RAISE(ABORT, 'reject owner'); END`)
  })
  expect(() => canvas.list()).toThrow('reject owner')
  expect(canvas.read(second)).toEqual(previous)
  database.transaction(db => { db.exec('DROP TRIGGER reject_owner') })
  const waiting = reopened.nextDelta(second, previous.seq, new AbortController().signal)
  expect(canvas.list()).toHaveLength(3)
  expect(await waiting).toMatchObject({ seq: 2 })
  const initial = canvas.workspaces()
  const alpha = { kind: 'project', id: initial[0]!.projectId } as const
  const beta = { kind: 'project', id: initial[1]!.projectId } as const
  expect(reopened.list({ projectId: alpha.id })).toHaveLength(2)
  expect(reopened.list({ projectId: beta.id }).map(item => item.id)).toEqual([third])
  expect(assets.list(alpha).map(item => item.name).sort()).toEqual(['小雪', '小雪 (2)'])
  expect(assets.list(beta).map(item => item.name)).toEqual(['小雪'])
  for (const { doc, id, ids, text } of rows) {
    const scope = id === third ? beta : alpha
    const ref = docs.read(doc.id, { version: 1 }).content
    expect(docs.read(doc.id).document.scope).toEqual(scope)
    expect(resolveIds(scope, ref)).toEqual(ids)
    expect(ref).toBe(id === second ? '🎬 @char_1-2 与 @char_1-2，保留 @@char_1。' : text)
    const data = reopened.read(id).nodes[0]!.data
    if (data.nodeType !== 'text') throw new Error('缺少旧画布的文字节点')
    expect(data.text).toBe(ref)
    expect(resolveIds(scope, data.text)).toEqual(ids)
  }
  const migrated = canvas.read(second)
  expect(migrated.seq).toBe(2)
  const edit = canvas.apply(second, [{ op: 'update_node', nodeId: previous.nodes[0]!.id, patch: {
    nodeType: 'text', title: '迁移后编辑',
  } }], { author: 'person', clientId: 'test' })
  expect(edit.seq).toBe(3)
  const revision = () => database.read(db => db.get('SELECT count(*) n FROM cloud_outbox'))
  const before = revision()
  registrations = [a]
  expect(canvas.workspaces()[1]?.workspaceId).toBeUndefined()
  registrations = [a, { ...b, title: '新乙', id: WorkspaceId('c') }]
  expect(canvas.workspaces()[1]).toMatchObject({ projectId: beta.id, title: '新乙' })
  canvas.keepWorkspace(beta.id)
  registrations = [a, { ...b, path: '/moved', id: WorkspaceId('c') }, { ...b, id: WorkspaceId('d') }]
  const moved = canvas.workspaces()
  expect(moved.find(item => item.path === '/moved')).toMatchObject({ projectId: beta.id, keepHere: true })
  expect(moved.find(item => item.path === '/film')?.keepHere).toBeUndefined()
  expect(moved.find(item => item.path === '/film')?.projectId).not.toBe(beta.id)
  expect(canvas.workspaces()).toEqual(moved)
  expect(revision()).toEqual(before)
  const edited = canvas.read(second)
  reopened.dispose()
  const afterRestart = open()
  onTestFinished(() => { afterRestart.dispose() })
  expect(afterRestart.read(second)).toEqual(edited)
  expect(afterRestart.read(second).nodes[0]?.data).toMatchObject({
    title: '迁移后编辑', text: docs.read(rows[1]!.doc.id).content,
  })
})

it('新建画布等待默认工作区登记，完成前不写入，完成后只创建一张', async () => {
  const { ctx, database } = setup()
  const provider = new CanvasYjsProviderService(database, Config({}))
  onTestFinished(() => { provider.dispose() })
  const canvas = new CanvasServiceController(ctx, provider)
  const remote = new CanvasRemoteController(ctx, Config({}))
  const registration = { id: WorkspaceId('first'), title: '默认', path: '/default-workspace', createdAt: '1', sessionIds: [] }
  const ready = Promise.withResolvers<undefined>()
  let registered = false
  ctx.provide('workspaceRegistry', { list: () => registered ? [registration] : [] })
  ctx.provide('workspaceController', {
    async initializeDefault() {
      await ready.promise
      registered = true
    },
  })
  const creation = remote.create({ title: '第一张' })
  expect(canvas.list()).toHaveLength(0)
  ready.resolve(undefined)
  const created = await creation
  expect(created.projectId).toBeDefined()
  expect(created.projectId).toBe(canvas.workspaces()[0]?.projectId)
  expect(canvas.list()).toEqual([created])
})

it('默认工作区初始化失败时新建明确报错且不写入', async () => {
  const { ctx, database } = setup()
  const provider = new CanvasYjsProviderService(database, Config({}))
  onTestFinished(() => { provider.dispose() })
  const canvas = new CanvasServiceController(ctx, provider)
  const remote = new CanvasRemoteController(ctx, Config({}))
  const cause = new Error('read-only directory')
  ctx.provide('workspaceRegistry', { list: () => [] })
  ctx.provide('workspaceController', { initializeDefault: async () => { throw cause } })
  await expect(remote.create({ title: '第一张' })).rejects.toMatchObject({ code: 'canvas/workspace-unavailable', isDSHRemoteError: true, cause: { cause } })
  expect(canvas.list()).toHaveLength(0)
})

it('在本工作区继续的选择随目录保留，改名和重新登记后仍有效，不影响其他工作区', () => {
  const { ctx, database } = setup()
  const a = { id: WorkspaceId('a'), title: '甲', path: '/default-workspace', createdAt: '1', sessionIds: [] }
  const b = { id: WorkspaceId('b'), title: '乙', path: '/film', createdAt: '2', sessionIds: [] }
  let registrations = [a, b]
  ctx.provide('workspaceRegistry', { list: () => registrations })
  const provider = new CanvasYjsProviderService(database, Config({}))
  onTestFinished(() => { provider.dispose() })
  const canvas = new CanvasServiceController(ctx, provider)
  const kept = () => canvas.workspaces().map(item => [item.title, item.keepHere ?? false])
  expect(kept()).toEqual([['甲', false], ['乙', false]])
  canvas.keepWorkspace(canvas.workspaces()[1]!.projectId)
  expect(kept()).toEqual([['甲', false], ['乙', true]])
  registrations = [a]
  expect(kept()).toEqual([['甲', false], ['乙', true]])
  registrations = [a, { ...b, id: WorkspaceId('c'), title: '丙' }]
  expect(kept()).toEqual([['甲', false], ['丙', true]])
  expect(() => { canvas.keepWorkspace(newProjectId()) }).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
})
