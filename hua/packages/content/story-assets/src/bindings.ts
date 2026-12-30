/** 会话关闭或任务重试后，仍按提交时的状态 ID 绑定结果。 */
import { ASSET_IMAGE_REQUEST_MIGRATIONS } from './request-migrations.ts'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { GenTaskIdSchema, TaskOriginSchema, type TaskOrigin } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import type { GenTask } from '@hua/gen-tasks'
import type { AssetVariant, ImageRequest } from './contract.ts'
import { imageRequest, imageRequestSchema, resultPolicySchema } from './image-policy.ts'

function taskFor(ctx: Context, row: SqliteRow) {
  if (row.task_id) return ctx.genTasks.get(GenTaskIdSchema.parse(row.task_id))
  const origin = TaskOriginSchema.parse(JSON.parse(String(row.origin_json)))
  return ctx.genTasks.list({ origin, limit: 1 })[0]
}

/**
 * @param ctx - 当前助手的 Host 服务。
 * @param session - 原会话 ID。
 * @param call - 整批资产图使用的工具调用 ID。
 * @returns 首项登记后整次调用即已受理，包括中途停止的批次。
 */
export function acceptedBatch(ctx: Context, session: string, call: string) {
  return ctx.huaDb.read(db => !!db.get(
    'SELECT 1 FROM asset_image_requests WHERE session_id=? AND call_id=? LIMIT 1', [session, call],
  ))
}

/** 查询尚未绑定、不能重新提交的任务。已失败的下载只能重试下载。 */
export function pendingImages(ctx: Context, variant: AssetVariant) {
  const rows = ctx.huaDb.read(db => db.all(
    'SELECT origin_json,task_id FROM asset_image_requests WHERE variant_id=? AND linked=0 ORDER BY rowid DESC',
    [variant.id],
  ))
  return rows.flatMap(row => {
    const task = taskFor(ctx, row)
    // 流程提交失败时没有持久任务，也不会向供应商派发。
    if (!task || task.status === 'cancelled') return []
    if (task.status === 'failed' && task.errorCode !== 'HUA_TASK_DOWNLOAD_FAILED') return []
    const reason = task.status === 'unknown' ? '提交结果待核实，勿重复生成'
      : task.status === 'succeeded' ? '已出图，待核对绑定'
      : task.status === 'failed' ? '请只重试下载' : '正在生成'
    return [{ taskId: task.id, status: task.status, reason }]
  })
}

/** 新调用只补画已知失败或缺图的目标。 */
export function priorImage(ctx: Context, variant: AssetVariant) {
  const pending = pendingImages(ctx, variant)[0]
  return pending && `${pending.reason} ${pending.taskId}`
}

/** 在计费前记录节点和状态，不从模型填写的标题或提示词推断绑定目标。 */
export function reserveImage(ctx: Context, origin: TaskOrigin, variant: AssetVariant, request: ImageRequest) {
  const { initiator } = origin
  if (initiator.author !== 'agent') throw new Error('Expected an agent task')
  ctx.huaDb.transaction(db => db.run(
    'INSERT INTO asset_image_requests(request_id,session_id,call_id,variant_id,variant_ref,origin_json,request_json) VALUES(?,?,?,?,?,?,?)',
    [origin.nodeId, initiator.sessionId, initiator.callId, variant.id, variant.refKey, JSON.stringify(origin), JSON.stringify(request)],
  ))
}

function requestFor(ctx: Context, task: GenTask) {
  const row = ctx.huaDb.read(db => db.get(
    'SELECT * FROM asset_image_requests WHERE task_id=? OR (task_id IS NULL AND request_id=?)', [task.id, task.origin.nodeId],
  ))
  if (!row || !isDeepStrictEqual(TaskOriginSchema.parse(JSON.parse(String(row.origin_json))), task.origin)) return undefined
  return row
}

// Each run has its own snapshot, even when a person reuses an agent-created node.
function captureNode(ctx: Context, task: GenTask) {
  if (task.status !== 'queued' || task.statusVersion !== 1) return
  const { nodeId, canvasId } = task.origin
  const reserved = requestFor(ctx, task)
  if (reserved) {
    ctx.huaDb.transaction(db => db.run('UPDATE asset_image_requests SET task_id=? WHERE request_id=? AND task_id IS NULL',
      [task.id, nodeId]))
    return
  }
  const node = ctx.huaDb.read(db => db.get(`SELECT v.asset_id,v.id,n.result_policy
    FROM story_asset_image_nodes n JOIN story_asset_variants v ON n.variant_id=v.id
    WHERE n.node_id=? AND v.deleted_at IS NULL`, [nodeId]))
  if (!node) return
  const asset = ctx.storyAssets.get(node.asset_id as AssetVariant['assetId'])
  const variant = asset.variants.find(v => v.id === node.id)
  const { projectId } = ctx.canvas.get(canvasId)
  if (!variant || asset.scope.id !== (projectId ?? canvasId)) return
  const request = imageRequest(asset, variant, ctx.styleProfiles.read(asset.scope)?.image, resultPolicySchema.parse(node.result_policy))
  ctx.huaDb.transaction(db => db.run(
    `INSERT INTO asset_image_requests(request_id,task_id,session_id,call_id,variant_id,variant_ref,origin_json,request_json)
     VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING`,
    [task.id, task.id, 'canvas', task.id, variant.id, variant.refKey, JSON.stringify(task.origin), JSON.stringify(request)],
  ))
}

/** 后台通知使用提交时的状态引用，重试时仍能定位原状态。 */
export function requestedVariant(ctx: Context, task: GenTask) {
  const row = requestFor(ctx, task)
  return row && String(row.variant_ref)
}

/** 返回当前仍绑定的图片引用。重放成功回执不会恢复用户已移除的图片。 */
export function bindImage(ctx: Context, task: GenTask) {
  if (task.status !== 'succeeded') return undefined
  const row = requestFor(ctx, task)
  if (!row) return undefined
  const { canvasId } = task.origin
  const { projectId } = ctx.canvas.get(canvasId)
  const target = ctx.storyAssets.resolveRef(projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }, String(row.variant_ref))
  if (target?.kind !== 'variant' || target.variantId !== row.variant_id) return undefined
  const outputs = task.resources.filter(item => item.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal)
  if (!outputs.length) return undefined
  let imageId = row.image_id
  if (row.linked !== 1) {
    const request = imageRequestSchema.parse(JSON.parse(String(row.request_json)))
    ctx.storyAssets.applyImageResults(target.variantId, task.id, request, outputs.map(item => item.mediaId), (id, session) => {
      const record = (db: SqliteSession) => db.run(
        'UPDATE asset_image_requests SET linked=1,task_id=?,image_id=? WHERE request_id=?',
        [task.id, id, String(row.request_id)],
      )
      if (session) record(session)
      else ctx.huaDb.transaction(record)
      imageId = id
    })
  }
  const detail = ctx.storyAssets.get(target.assetId)
  return [...detail.images, ...detail.candidates ?? []].find(image => image.id === imageId)
}

/** 各预设共享本地任务记录，恢复只读已有任务，不发起生成。 */
export function installBindings(ctx: Context) {
  // 迁移同步完成即释放注册，其他会话可在同一个 HuaDb 上加载本插件。
  const release = ctx.huaDb.registerMigrations('asset_image_requests', ASSET_IMAGE_REQUEST_MIGRATIONS)
  release()
  function settle(task: GenTask) {
    try {
      bindImage(ctx, task)
    } catch (error) {
      ctx.logger('hua-story-assets').warn('资产图片关联失败，已保留生成结果', { taskId: task.id, error })
    }
  }
  ctx.on('hua/task/updated', (task, previous) => {
    if (previous !== undefined) return
    try {
      captureNode(ctx, task)
    } catch (error) {
      ctx.logger('hua-story-assets').warn('无法记录资产图用途，结果将保留在画布', { taskId: task.id, error })
    }
  })
  ctx.on('hua/task/settled', settle)
  for (const row of ctx.huaDb.read(db => db.all('SELECT origin_json,task_id FROM asset_image_requests WHERE linked=0'))) {
    const task = taskFor(ctx, row)
    if (task) settle(task)
  }
}
