/** 画布拆分记录。只保存定位信息、校验摘要和更新前的原文，撤销不依赖内存里的历史栈。 */
import { createHash, randomUUID } from 'node:crypto'
import type { CanvasMeta, CanvasOrigin, CanvasSnapshot, CanvasSplit, CanvasSplitResult } from '@hua/canvas'
import { CanvasIdSchema, NodeIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { newCanvasId, type CanvasId, type NodeId } from '@hua/ids'
import { z } from 'zod'
import { invalidOperation } from './operations.ts'

type Origin = Extract<CanvasOrigin, { author: 'agent' }>
type Part = CanvasSplit['parts'][number]
const entries = z.array(z.object({
  canvasId: CanvasIdSchema, nodeId: NodeIdSchema, title: z.string(), hash: z.string(), frame: z.string(),
  previous: z.object({ title: z.string(), text: z.string() }).optional(),
})).nonempty()
type Entry = z.infer<typeof entries>[number]
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const active = `undone=0 AND NOT EXISTS (SELECT 1 FROM canvas_splits child WHERE child.previous_id=s.id AND child.undone=0)`

interface Writer {
  get(id: CanvasId): CanvasMeta
  read(id: CanvasId): CanvasSnapshot
  write(id: CanvasId, part: Part, nodeId?: NodeId): { nodeId: NodeId; frame: string }
  remove(id: CanvasId): void
}

function original(writer: Writer, entry: Entry, projectId: string) {
  const meta = writer.get(entry.canvasId)
  const snapshot = writer.read(entry.canvasId)
  const node = snapshot.nodes.find(item => item.id === entry.nodeId)
  if (meta.projectId !== projectId || meta.title !== entry.title || node?.data.nodeType !== 'text'
    || node.data.title !== entry.title || hash(node.data.text) !== entry.hash) {
    throw invalidOperation('画布已改名或原文节点已改变，请核对后另建，保留现有编辑')
  }
  return { meta, snapshot, part: { title: entry.title, text: node.data.text } }
}

function result(status: CanvasSplitResult['status'], batchId: string, items: Entry[]): CanvasSplitResult {
  return { status, batchId, canvases: items.map(({ canvasId, nodeId, title }) => ({ canvasId, nodeId, title })) }
}

/** 在同一写事务中核对重复提交、来源与用户选择，避免同时提交两次。 */
export function split(db: SqliteSession, writer: Writer, input: CanvasSplit, origin: Origin): CanvasSplitResult {
  const { projectId, sourceKey, digest, decision, parts } = input
  if (!parts.length || parts.some(part => !part.text.trim() || part.title !== part.title.trim())) throw invalidOperation('请提供非空的原文片段')
  const latest = db.get(`SELECT id, entries FROM canvas_splits s WHERE project_id=? AND (source_key=? OR digest=?)
    AND ${active} ORDER BY rowid DESC LIMIT 1`, [projectId, sourceKey, digest])
  const prior = latest ? entries.parse(JSON.parse(String(latest.entries))) : []
  if (latest && !decision) {
    const live = prior.flatMap(item => {
      const row = db.get('SELECT title FROM canvases WHERE id=? AND project_id=? AND deleted_at IS NULL', [item.canvasId, projectId])
      return row ? [{ ...item, title: String(row.title) }] : []
    })
    return result('existing', String(latest.id), live)
  }
  if (decision && decision.batchId !== latest?.id) throw invalidOperation('批次已变化，请先重新查询该来源的画布')
  const update = decision?.action === 'update'
  if (update && parts.length !== prior.length) throw invalidOperation('更新须与已有画布数量一致，请核对分段或选择另建')
  const items = parts.map((part, index) => {
    const old = update ? prior[index] : undefined
    const previous = old && original(writer, old, projectId).part
    const canvasId = old?.canvasId ?? newCanvasId()
    const { nodeId, frame } = writer.write(canvasId, part, old?.nodeId)
    return { canvasId, nodeId, frame, title: part.title, hash: hash(part.text), previous }
  })
  const batchId = randomUUID()
  db.run(`INSERT INTO canvas_splits (id,project_id,source_key,digest,session_id,call_id,previous_id,entries)
    VALUES (?,?,?,?,?,?,?,?)`, [batchId, projectId, sourceKey, digest, origin.sessionId, origin.callId,
    update ? decision.batchId : null, JSON.stringify(items)])
  return result(update ? 'updated' : 'created', batchId, items)
}

/** 更新只还原原文和标题。新建批次一旦有对话、其它节点或编辑就不能整体删除。 */
export function undoSplit(db: SqliteSession, writer: Writer, batchId: string, origin: Origin): CanvasSplitResult {
  const row = db.get(`SELECT project_id,entries FROM canvas_splits s WHERE id=? AND session_id=? AND ${active}`, [batchId, origin.sessionId])
  if (!row) throw invalidOperation('请使用本会话未撤销、未被更新的拆分批次 ID')
  const items = entries.parse(JSON.parse(String(row.entries)))
  for (const item of items) {
    const { meta, snapshot } = original(writer, item, String(row.project_id))
    if (item.previous) writer.write(item.canvasId, item.previous, item.nodeId)
    else {
      if (meta.sessionId || snapshot.nodes.length !== 1 || snapshot.edges.length || JSON.stringify(snapshot.nodes[0]?.frame) !== item.frame) {
        throw invalidOperation('画布已有对话或其它内容，无法整批删除')
      }
      writer.remove(item.canvasId)
    }
  }
  db.run('UPDATE canvas_splits SET undone=1 WHERE id=?', [batchId])
  return result('undone', batchId, items)
}
