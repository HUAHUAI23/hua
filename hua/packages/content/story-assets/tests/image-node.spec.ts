/** 画布节点可多次运行，未完成任务按提交时的信息恢复。 */
import { ModelKeySchema } from '@hua/contracts'
import type { CanvasService } from '@hua/canvas'
import { openTestDatabase } from '@hua/db'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { expect, it, onTestFinished, vi } from 'vitest'
import { install } from './host.ts'
import * as assets from '@hua/story-assets'

it('重启后按各次提交时的用途、风格和主图选择处理同一节点的乱序回执', async () => {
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
