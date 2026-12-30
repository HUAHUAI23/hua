/** 画布节点可多次运行，未完成任务按提交时的信息恢复。 */
import { ModelKeySchema } from '@hua/contracts'
import type { CanvasService } from '@hua/canvas'
import { openTestDatabase } from '@hua/db'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import * as styles from '@hua/style-profiles'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { expect, it, onTestFinished, vi } from 'vitest'
import { install } from './host.ts'
import * as assets from '@hua/story-assets'

async function setup() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx, plugin } = await install(database)
  const tasks = new Map<string, GenTask>()
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const nodeId = newNodeId()
  const profiles = createFakeStyleProfiles()
  ctx.provide('styleProfiles', profiles)
  Object.assign(ctx.mediaStore, { registerOwnerScope: () => () => undefined })
  ctx.provide('canvas', { get: () => ({ id: scope.id, title: 'A', createdAt: 1, updatedAt: 1 }) } as Pick<CanvasService, 'get'> as CanvasService)
  ctx.provide('genTasks', { get: id => tasks.get(id) } as Pick<GenTasks, 'get'> as GenTasks)
  await vi.waitFor(() => { expect(database.read(db => db.get("SELECT 1 FROM sqlite_schema WHERE name='asset_image_requests'"))).toBeDefined() })
  const asset = ctx.storyAssets.upsert(scope, { name: '猫', type: 'character' }, { author: 'person' })
  const variant = asset.defaultVariantId
  const submit = (policy: assets.ImageResultPolicy) => {
    ctx.storyAssets.setImageNode(variant, nodeId, policy)
    const id = newGenTaskId()
    const queued: GenTask = {
      id, origin: { kind: 'canvas_node', initiator: { author: 'person' }, nodeId, canvasId: scope.id },
      draft: { model: ModelKeySchema.parse('mock'), params: {}, media: [] }, model: 'mock', idempotencyKey: id, config: {}, source: 'byok',
      status: 'queued', statusVersion: 1, attempt: 0, resources: [], createdAt: 1, updatedAt: 1, deadlineAt: 99,
      estimate: { amount: 0, currency: 'USD', metrics: { images: 1 } },
    }
    ctx.emit('hua/task/updated', queued)
    return { ...queued, status: 'succeeded' as const, statusVersion: 2,
      resources: [{ role: 'output', slot: 'image', ordinal: 0, mediaId: newMediaObjectId() }] }
  }
  return { ctx, database, plugin, tasks, scope, asset, variant, submit, profiles }
}

it('重启后按各次提交时的用途、风格和主图选择处理同一节点的乱序回执', async () => {
  const { ctx, plugin, tasks, scope, asset, variant, submit, profiles } = await setup()
  const late = submit('primary')
  const candidate = submit('candidate')
  const extra = submit('additional')
  ctx.emit('hua/task/settled', extra)
  const chosen = ctx.storyAssets.addImage(variant, newMediaObjectId(), { isPrimary: true })
  await plugin.dispose()
  profiles.save(scope, { summary: '素描', image: { prompt: '素描' }, video: { prompt: '固定' } }, null)
  tasks.set(candidate.id, candidate)
  tasks.set(late.id, late)
  await ctx.plugin(assets)
  await vi.waitFor(() => { expect(ctx.storyAssets.get(asset.id).candidates).toHaveLength(2) })
  const detail = ctx.storyAssets.get(asset.id)
  expect(detail.images.filter(image => image.isPrimary)).toEqual([chosen])
  expect(detail.images[0]).toMatchObject({ isPrimary: false, outdatedReasons: ['style'] })
  expect(detail.candidates).toMatchObject([{ candidateReason: 'selection_changed' }, { candidateReason: 'candidate' }])
  ctx.storyAssets.removeImage(detail.candidates![0]!.id)
  ctx.emit('hua/task/settled', late)
  expect(ctx.storyAssets.get(asset.id).candidates).toHaveLength(1)
})

it.each([false, true])('关联记录写入失败时主图和全部结果一起回滚，重放不恢复移除的图，混合输出 %s', async mixed => {
  const { ctx, database, plugin, tasks, asset, variant, submit } = await setup()
  const original = ctx.storyAssets.addImage(variant, newMediaObjectId())
  const extra = ctx.storyAssets.addImage(variant, newMediaObjectId())
  const task = submit('primary')
  const output = { role: 'output', slot: 'image', ordinal: 0, mediaId: extra.mediaId }
  task.resources = mixed ? [{ ...output, ordinal: 1, mediaId: newMediaObjectId() }, output] : [output]
  tasks.set(task.id, task)
  const linked = () => database.read(db => db.get('SELECT linked FROM asset_image_requests WHERE task_id=?', [task.id]))?.linked
  database.transaction(db => { db.exec(`CREATE TRIGGER reject_link BEFORE UPDATE OF linked ON asset_image_requests
    BEGIN SELECT RAISE(ABORT, 'failed receipt'); END`) })
  expect(() => assets.bindImage(ctx, task)).toThrow(assets.AssetError)
  expect(linked()).toBe(0)
  expect(ctx.storyAssets.get(asset.id).images).toEqual([original, extra])
  database.transaction(db => { db.exec('DROP TRIGGER reject_link') })
  expect(assets.bindImage(ctx, task)).toMatchObject({ id: extra.id, isPrimary: true })
  expect(linked()).toBe(1)
  const detail = ctx.storyAssets.get(asset.id)
  expect(detail.images).toHaveLength(mixed ? 3 : 2)
  for (const image of detail.images.slice(1)) ctx.storyAssets.removeImage(image.id)
  await plugin.dispose()
  await ctx.plugin(assets)
  ctx.emit('hua/task/settled', task)
  expect(assets.bindImage(ctx, task)).toBeUndefined()
  expect(ctx.storyAssets.get(asset.id).images).toEqual([{ ...original, isPrimary: false }])
  expect(ctx.storyAssets.get(asset.id).candidates).toBeUndefined()
})

it('迟到结果与旧图相同，任务回执仍定位到候选，放弃后不会指向旧图', async () => {
  const { ctx, asset, variant, submit } = await setup()
  const old = ctx.storyAssets.addImage(variant, newMediaObjectId())
  const task = submit('primary')
  task.resources[0]!.mediaId = old.mediaId
  const selected = ctx.storyAssets.addImage(variant, newMediaObjectId(), { isPrimary: true })
  const candidate = assets.bindImage(ctx, task)!
  expect(candidate).toMatchObject({ candidateReason: 'selection_changed', mediaId: old.mediaId })
  expect(assets.bindImage(ctx, task)).toEqual(candidate)
  ctx.storyAssets.removeImage(candidate.id)
  expect(assets.bindImage(ctx, task)).toBeUndefined()
  expect(ctx.storyAssets.get(asset.id).images).toEqual([{ ...old, isPrimary: false }, selected])
})

it('只修改同作用域画面风格会通知已打开的详情，恢复原风格后所有图片清除提示', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx } = await install(database)
  await ctx.plugin(styles)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const profile = { summary: '水墨', image: { prompt: '水墨' }, video: { prompt: '静止' } }
  const saved = ctx.styleProfiles.save(scope, profile, null)
  const asset = ctx.storyAssets.upsert(scope, { name: '猫', type: 'character' }, { author: 'person' })
  const variant = ctx.storyAssets.get(asset.id).variants[0]!
  for (const policy of ['primary', 'additional', 'candidate'] as const) {
    const request = assets.imageRequest(asset, variant, saved.image, policy)
    ctx.storyAssets.applyImageResults(variant.id, newGenTaskId(), request, [newMediaObjectId()])
  }
  const detail = () => ctx.storyAssets.get(asset.id)
  const original = detail()
  const ref = ctx.storyAssets.resolveRef(scope, asset.refKey, {})
  const changes: assets.AssetDetail[] = []
  ctx.on('hua/story-assets/changed', change => { changes.push(ctx.storyAssets.get(change.assetId)) })
  ctx.styleProfiles.save({ ...scope, id: newCanvasId() }, profile, null)
  const video = ctx.styleProfiles.save(scope, { ...profile, video: { prompt: '移动' } }, saved.rev)
  expect(changes).toEqual([])
  const changed = ctx.styleProfiles.save(scope, { ...profile, image: { ...profile.image, negativePrompt: '霓虹' } }, video.rev)
  expect(changes).toMatchObject([{
    images: [{ isPrimary: true, outdatedReasons: ['style'] }, { isPrimary: false, outdatedReasons: ['style'] }],
    candidates: [{ outdatedReasons: ['style'] }],
  }])
  expect(ctx.storyAssets.resolveRef(scope, asset.refKey, {})).toEqual(ref)
  ctx.styleProfiles.save(scope, profile, changed.rev)
  expect(changes).toHaveLength(2)
  expect(changes[1]).toEqual(original)
})
