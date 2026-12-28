import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { Config as MediaConfig } from '@hua/media-store'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { Store } from '../../../media/media-store/src/store.ts'
import { createStoryAssets } from '../../../content/story-assets/src/store.ts'
import { STORY_ASSET_MIGRATIONS } from '../../../content/story-assets/src/migrations.ts'
import { createDocumentsService, DOCUMENT_MIGRATIONS } from '../../../content/documents/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasServiceController, CanvasYjsProviderService } from '../src/index.ts'
import { syncWorkspaces } from '../src/workspaces.ts'

it('按主会话迁移，保留同名角色、引用和文档版本；工作区改名、移除和重新添加不改变归属', () => {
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
  const docs = createDocumentsService(ctx)
  const open = () => new CanvasYjsProviderService(database, { snapshotUpdateThreshold: 50, snapshotIdleMs: 1000, maxFrameBytes: 1048576, ackTimeoutMs: 1000 })
  const provider = open()
  const legacy = new CanvasServiceController(ctx, provider)
  const first = legacy.create({ title: '1' }).id
  const second = legacy.create({ title: '2' }).id
  const third = legacy.create({ title: '3' }).id
  const session = SessionId('third')
  legacy.bindSession(third, session)
  const rows = [first, second, third].map(id => {
    const scope = { kind: 'canvas', id } as const
    const asset = assets.upsert(scope, { type: 'character', name: '小雪', description: id }, { author: 'person' })
    const text = '@' + asset.refKey
    const doc = docs.create(scope, { title: '分镜', content: text, kind: 'storyboard', author: 'person' })
    legacy.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: '文字', text } }], { author: 'person', clientId: 'test' })
    return { asset, doc, id }
  })
  provider.dispose()
  const a = { id: WorkspaceId('a'), title: '甲', path: '/default-workspace', createdAt: '1', sessionIds: [] }
  const b = { id: WorkspaceId('b'), title: '乙', path: '/film', createdAt: '2', sessionIds: [session] }
  const initial = syncWorkspaces(database, [b, a])
  const reopened = open()
  onTestFinished(() => { reopened.dispose() })
  const alpha = { kind: 'project', id: initial[0]!.projectId } as const
  const beta = { kind: 'project', id: initial[1]!.projectId } as const
  expect(reopened.list({ projectId: alpha.id })).toHaveLength(2)
  expect(reopened.list({ projectId: beta.id }).map(item => item.id)).toEqual([third])
  expect(assets.list(alpha).map(item => item.name).sort()).toEqual(['小雪', '小雪 (2)'])
  expect(assets.list(beta).map(item => item.name)).toEqual(['小雪'])
  for (const { asset, doc, id } of rows) {
    const scope = id === third ? beta : alpha
    const ref = docs.read(doc.id, { version: 1 }).content
    expect(docs.read(doc.id).document.scope).toEqual(scope)
    expect(assets.resolveRef(scope, ref)?.assetId).toBe(asset.id)
    expect(reopened.read(id).nodes[0]?.data).toMatchObject({ text: ref })
  }
  const revision = () => database.read(db => db.get('SELECT count(*) n FROM cloud_outbox'))
  const before = revision()
  expect(syncWorkspaces(database, [a])[1]?.workspaceId).toBeUndefined()
  expect(syncWorkspaces(database, [a, { ...b, title: '新乙', id: WorkspaceId('c') }])[1]).toMatchObject({ projectId: beta.id, title: '新乙' })
  expect(revision()).toEqual(before)
})
