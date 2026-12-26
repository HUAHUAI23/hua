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

/** 重放成功回执只绑定一次，用户移除后不再恢复。 */
export function bindImage(ctx: Context, task: GenTask) {
  if (task.status !== 'succeeded' || task.origin.initiator.author !== 'agent') return false
  const { canvasId, nodeId } = task.origin
  const row = ctx.huaDb.read(db => db.get('SELECT * FROM asset_image_requests WHERE node_id=?', [nodeId]))
  if (!row || !isDeepStrictEqual(TaskOriginSchema.parse(JSON.parse(String(row.origin_json))), task.origin)) return false
  if (row.linked === 1) return true
  const { projectId } = ctx.canvas.get(canvasId)
  const target = ctx.storyAssets.resolveRef(projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }, String(row.variant_ref))
  if (target?.kind !== 'variant' || target.variantId !== row.variant_id) return false
  const outputs = task.resources.filter(item => item.role === 'output')
  if (!outputs.length) return false
  for (const item of outputs) ctx.storyAssets.addImage(target.variantId, item.mediaId)
  ctx.huaDb.transaction(db => db.run('UPDATE asset_image_requests SET linked=1 WHERE node_id=?', [nodeId]))
  return true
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
