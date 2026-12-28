/** 工作区注册可撤销，创作数据通过规范目录保留稳定的 UUIDv7。 */
import { basename } from 'node:path'
import type { Workspace } from '@deepseek-ai/dsh-workspace/types'
import type { CanvasWorkspace } from '@hua/canvas'
import { CanvasIdSchema, extractReferences, ProjectIdSchema } from '@hua/contracts'
import type { HuaDb, SqliteSession } from '@hua/db'
import { newProjectId, type CanvasId, type ProjectId } from '@hua/ids'
import * as Y from 'yjs'

type Registration = Pick<Workspace, 'id' | 'title' | 'path' | 'createdAt' | 'sessionIds'>

/**
 * @param database - 本地创作库。
 * @param registrations - 底座当前登记的目录。
 * @param rooms - 已加载的画布，未加载的画布从数据库恢复，无需保留增量。
 * @returns 目录映射和事务已提交的房间增量。
 */
export function syncWorkspaces(database: HuaDb, registrations: readonly Registration[], rooms: ReadonlyMap<CanvasId, unknown>) {
  const updates: { id: CanvasId; seq: number; update: Uint8Array; timestamp: number }[] = []
  const saved = database.read(db => db.all('SELECT * FROM canvas_workspaces ORDER BY rowid'))
  const projects = new Map<string, CanvasWorkspace>()
  const registered = new Map<string, string>()
  for (const row of saved) {
    const path = String(row.path)
    if (typeof row.workspace_id === 'string') registered.set(row.workspace_id, path)
    projects.set(path, { path, projectId: ProjectIdSchema.parse(row.project_id), title: String(row.title), sessionIds: [], ...(row.keep_here === 1 && { keepHere: true }) })
  }
  const current = registrations.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
  // 先按登记 ID 恢复移动，再允许新登记复用已腾出的旧路径。
  for (const { id, path } of current) {
    const previous = registered.get(id)
    if (!previous || previous === path) continue
    const item = projects.get(previous)
    if (!item || projects.has(path)) throw new Error('工作区目录已关联其他创作数据')
    projects.delete(previous)
    projects.set(path, { ...item, path })
  }
  const changed: (CanvasWorkspace & { workspaceId: Registration['id'] })[] = []
  for (const { path, id, title, sessionIds } of current) {
    const prior = projects.get(path)
    const item = { ...prior, path, workspaceId: id, projectId: prior?.projectId ?? newProjectId(), title, sessionIds }
    if (prior?.title !== title || registered.get(id) !== path) changed.push(item)
    projects.set(path, item)
  }
  const items = [...projects.values()]
  const fallback = items.find(item => basename(item.path) === 'default-workspace') ?? items[0]
  if (!fallback) return { workspaces: [], updates }
  if (changed.length || database.read(db => db.get('SELECT 1 FROM canvases WHERE project_id IS NULL LIMIT 1'))) {
    database.transaction(db => {
      for (const item of changed) {
        db.run(`UPDATE canvas_workspaces SET path=? WHERE workspace_id=?`, [item.path, item.workspaceId])
      }
      for (const item of changed) {
        db.run(`INSERT INTO canvas_workspaces(project_id,path,title,workspace_id) VALUES (?,?,?,?)
          ON CONFLICT(project_id) DO UPDATE SET title=excluded.title, workspace_id=excluded.workspace_id`,
          [item.projectId, item.path, item.title, item.workspaceId])
      }
      const legacy = db.all('SELECT id,session_id FROM canvases WHERE project_id IS NULL ORDER BY created_at,id')
      if (!legacy.length) return
      const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type='table'").map(row => row.name))
      // 作品与方法的复合外键必须一起迁移。
      db.exec('PRAGMA defer_foreign_keys=ON')
      for (const row of legacy) {
        const owner = items.find(item => item.sessionIds.some(id => id === row.session_id)) ?? fallback
        const id = CanvasIdSchema.parse(row.id)
        const delta = moveContent(db, id, owner.projectId, tables)
        if (delta && rooms.has(id)) updates.push({ id, ...delta })
        db.run('UPDATE canvases SET project_id=? WHERE id=?', [owner.projectId, id])
      }
    })
  }
  return { workspaces: [fallback, ...items.filter(item => item !== fallback)], updates }
}

function moveContent(db: SqliteSession, canvas: string, project: ProjectId, tables: ReadonlySet<unknown>) {
  const keys = new Map<string, string>()
  const scope = { scope_kind: 'project', scope_id: project }
  const source = "scope_kind='canvas' AND scope_id=?"
  const target = "scope_kind='project' AND scope_id=?"
  for (const table of ['story_assets', 'story_asset_variants', 'story_asset_images', 'documents', 'script_methods', 'scripts']) {
    if (!tables.has(table)) continue
    for (const row of db.all(`SELECT * FROM ${table} WHERE ${source} ORDER BY created_at,id`, [canvas])) {
      const id = String(row.id)
      const fields: Record<string, string | null> = { ...scope }
      if (typeof row.ref_key === 'string') {
        let key = row.ref_key
        for (let n = 2; db.get(`SELECT 1 FROM ${table} WHERE ${target} AND ref_key=?`, [project, key]); n++) {
          key = `${row.ref_key}-${n}`
        }
        if (key !== row.ref_key) {
          keys.set(row.ref_key, key)
          fields.ref_key = key
          if (table === 'story_asset_variants' && tables.has('asset_image_requests')) {
            db.run('UPDATE asset_image_requests SET variant_ref=? WHERE variant_id=?', [key, id])
          }
        }
      }
      if (row.deleted_at !== null) {
        // writeSyncable 的普通更新会复活墓碑；墓碑仍须占用新范围中的键。
        db.run(`UPDATE ${table} SET ${Object.keys(fields).map(key => key + '=?').join(',')} WHERE id=?`, [...Object.values(fields), id])
        continue
      }
      if (table === 'story_assets') {
        let key = String(row.name_key)
        for (let n = 2; db.get(`SELECT 1 FROM story_assets WHERE ${target} AND asset_type=? AND name_key=? AND deleted_at IS NULL`, [project, String(row.asset_type), key]); n++) {
          fields.name = `${String(row.name)} (${n})`
          key = fields.name.normalize('NFKC').trim().toLocaleLowerCase('und')
          fields.name_key = key
        }
      }
      if (table === 'script_methods' && row.library_state === 'active'
        && db.get(`SELECT 1 FROM script_methods WHERE ${target} AND library_state='active' AND deleted_at IS NULL`, [project])) {
        fields.library_state = 'available'
      }
      if (table === 'scripts' && row.create_request && db.get(`SELECT 1 FROM scripts WHERE ${target} AND create_request=?`, [project, row.create_request])) {
        fields.create_request = null
        fields.create_hash = null
      }
      if (table === 'documents' && keys.size) {
        for (const version of db.all('SELECT id,content FROM document_versions WHERE document_id=? AND deleted_at IS NULL', [id])) {
          const content = rewrite(String(version.content), keys)
          if (content !== version.content) db.writeSyncable('document_versions', { id: String(version.id), content })
        }
      }
      db.writeSyncable(table, { id, ...fields })
    }
  }
  if (keys.size) return rewriteCanvas(db, canvas, keys)
}

function rewrite(text: string, keys: ReadonlyMap<string, string>): string {
  let result = ''
  let cursor = 0
  for (const { start, end, refKey } of extractReferences(text)) {
    const replacement = keys.get(refKey)
    if (!replacement) continue
    result += text.slice(cursor, start) + '@' + replacement
    cursor = end
  }
  return result + text.slice(cursor)
}

// 从持久化状态生成增量，事务提交前不触碰已加载的房间。
function rewriteCanvas(db: SqliteSession, canvas: string, keys: ReadonlyMap<string, string>) {
  const doc = new Y.Doc()
  try {
    const snapshot = db.get('SELECT state,last_seq FROM canvas_snapshots WHERE canvas_id=?', [canvas])
    let seq = Number(snapshot?.last_seq ?? 0)
    if (snapshot?.state instanceof Uint8Array) Y.applyUpdate(doc, snapshot.state)
    for (const row of db.all('SELECT seq,"update" FROM canvas_updates WHERE canvas_id=? AND seq>? ORDER BY seq', [canvas, seq])) {
      if (row.update instanceof Uint8Array) Y.applyUpdate(doc, row.update)
      seq = Number(row.seq)
    }
    const vector = Y.encodeStateVector(doc)
    let changed = false
    for (const node of doc.getMap<Y.Map<unknown>>('nodes').values()) {
      const data = node.get('data')
      if (!(data instanceof Y.Map)) continue
      for (const field of ['text', 'prompt']) {
        const text: unknown = data.get(field)
        if (!(text instanceof Y.Text)) continue
        const value = rewrite(text.toJSON(), keys)
        if (text.toJSON() === value) continue
        text.delete(0, text.length)
        text.insert(0, value)
        changed = true
      }
    }
    if (!changed) return
    const update = Y.encodeStateAsUpdate(doc, vector)
    const timestamp = Date.now()
    db.run('INSERT INTO canvas_updates(canvas_id,seq,"update",origin_json,created_at) VALUES (?,?,?,?,?)',
      [canvas, seq + 1, update, JSON.stringify({ author: 'person', clientId: 'workspace-migration' }), timestamp])
    return { seq: seq + 1, update, timestamp }
  } finally {
    doc.destroy()
  }
}
