/** 会话关闭或任务重试后，仍按提交时的状态 ID 绑定结果。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { TaskOriginSchema, type TaskOrigin } from '@hua/contracts'
import type { SqliteRow } from '@hua/db'
import type { GenTask } from '@hua/gen-tasks'
import type { AssetVariant } from '@hua/story-assets'

function taskFor(ctx: Context, row: SqliteRow) {
  const origin = TaskOriginSchema.parse(JSON.parse(String(row.origin_json)))
  return ctx.genTasks.list({ origin, limit: 1 })[0]
}

/** 同一调用不会再次提交。其他调用只补画已知失败或缺图的目标。 */
export function priorImage(ctx: Context, variant: AssetVariant, session: string, call: string) {
  const rows = ctx.huaDb.read(db => db.all(
    'SELECT * FROM asset_image_requests WHERE variant_id=? AND (linked=0 OR (session_id=? AND call_id=?)) ORDER BY rowid DESC',
    [variant.id, session, call],
  ))
  for (const row of rows) {
    if (row.session_id === session && row.call_id === call) return '此调用已提交，请核对原任务'
    const task = taskFor(ctx, row)
    // 流程提交失败时没有持久任务，也不会向供应商派发。
    if (!task) continue
    if (task.status === 'unknown') return '提交结果待核实，勿重复生成'
    if (task.status === 'succeeded') return `已出图，待核对绑定 ${task.id}`
    if (task.status === 'failed' && task.errorCode === 'HUA_TASK_DOWNLOAD_FAILED') return `请只重试下载 ${task.id}`
    if (task.status !== 'failed' && task.status !== 'cancelled') return `正在生成 ${task.id}`
  }
  return undefined
}

/** 在计费前记录节点和状态，不从模型填写的标题或提示词推断绑定目标。 */
export function reserveImage(ctx: Context, origin: TaskOrigin, variant: AssetVariant) {
  const { initiator } = origin
  if (initiator.author !== 'agent') throw new Error('Expected an agent task')
  ctx.huaDb.transaction(db => db.run(
    'INSERT INTO asset_image_requests(node_id,session_id,call_id,variant_id,variant_ref,origin_json) VALUES(?,?,?,?,?,?)',
    [origin.nodeId, initiator.sessionId, initiator.callId, variant.id, variant.refKey, JSON.stringify(origin)],
  ))
}

function requestFor(ctx: Context, task: GenTask) {
  if (task.origin.initiator.author !== 'agent') return undefined
  const row = ctx.huaDb.read(db => db.get('SELECT * FROM asset_image_requests WHERE node_id=?', [task.origin.nodeId]))
  if (!row || !isDeepStrictEqual(TaskOriginSchema.parse(JSON.parse(String(row.origin_json))), task.origin)) return undefined
  return row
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
  const { canvasId, nodeId } = task.origin
  const { projectId } = ctx.canvas.get(canvasId)
  const target = ctx.storyAssets.resolveRef(projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }, String(row.variant_ref))
  if (target?.kind !== 'variant' || target.variantId !== row.variant_id) return undefined
  const [first, ...rest] = task.resources.filter(item => item.role === 'output')
  if (!first) return undefined
  if (row.linked === 1) {
    return ctx.storyAssets.get(target.assetId).images.find(image =>
      image.variantId === target.variantId && image.mediaId === first.mediaId)?.refKey
  }
  const image = ctx.storyAssets.addImage(target.variantId, first.mediaId)
  for (const item of rest) ctx.storyAssets.addImage(target.variantId, item.mediaId)
  ctx.huaDb.transaction(db => db.run('UPDATE asset_image_requests SET linked=1 WHERE node_id=?', [nodeId]))
  return image.refKey
}

/** 各预设共享本地任务记录，恢复只读已有任务，不发起生成。 */
export function installBindings(ctx: Context) {
  // 迁移同步完成即释放注册，其他会话可在同一个 HuaDb 上加载本插件。
  const release = ctx.huaDb.registerMigrations('asset_image_requests', [{
    version: 1,
    up(db) {
      db.exec(`CREATE TABLE asset_image_requests (
        node_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, call_id TEXT NOT NULL,
        variant_id TEXT NOT NULL, variant_ref TEXT NOT NULL, origin_json TEXT NOT NULL,
        linked INTEGER NOT NULL DEFAULT 0, UNIQUE(variant_id, session_id, call_id)
      ) STRICT`)
    },
  }])
  release()
  function settle(task: GenTask) {
    try {
      bindImage(ctx, task)
    } catch (error) {
      ctx.logger('hua-tool-assets').warn('资产图片关联失败，已保留生成结果', { taskId: task.id, error })
    }
  }
  ctx.on('hua/task/settled', settle)
  for (const row of ctx.huaDb.read(db => db.all('SELECT origin_json FROM asset_image_requests WHERE linked=0'))) {
    const task = taskFor(ctx, row)
    if (task) settle(task)
  }
}
