/** 只迁移有效集合和条目。旧正文在文件逐一核对完成后才随备份队列一起清除。 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { HuaDb } from '@hua/db'
import { directory } from './catalog.ts'

function safeName(raw: string): string {
  const name = raw.trim().replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/^\.+/u, '_')
  // 为扩展名和重名后缀留出空间，同时满足按字节计数的文件系统。
  let stem = ''
  for (const point of name) {
    if (Buffer.byteLength(stem + point) > 220) break
    stem += point
  }
  stem = stem.replace(/[. ]+$/u, '') || '未命名'
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(stem) ? '_' + stem : stem
}

function key(name: string) {
  return name.normalize('NFC').toLowerCase()
}

function unique(used: Set<string>, stem: string, extension = '', conflict?: (name: string) => boolean) {
  let name = stem + extension
  for (let n = 2; used.has(key(name)) || conflict?.(name); n++) name = `${stem} (${n})${extension}`
  used.add(key(name))
  return name
}

function ensureFolder(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path)
  if (!lstatSync(path).isDirectory()) throw new HarnessError('请检查知识库目录，不能使用文件或链接。', 'HUA_KNOWLEDGE_DIRECTORY')
}

function exportEntry(folder: string, used: Set<string>, name: string, body: Uint8Array) {
  const stem = safeName(name.replace(/\.(?:md|markdown|txt)$/iu, ''))
  const extension = /\.txt$/iu.test(name) ? '.txt' : '.md'
  const filename = unique(used, stem, extension, candidate => {
    const file = join(folder, candidate)
    const info = lstatSync(file, { throwIfNoEntry: false })
    // 另一条重名资料可能已经导出到这个路径，留给它在重试时核对。
    return !!info && (!info.isFile() || info.size !== body.length || !readFileSync(file).equals(body))
  })
  const file = join(folder, filename)
  if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, body, { flag: 'wx', flush: true })
  if (!lstatSync(file).isFile() || !readFileSync(file).equals(body)) {
    throw new HarnessError('资料写入不完整，原数据已保留。', 'HUA_KNOWLEDGE_INCOMPLETE')
  }
}

/**
 * @param database - 已应用知识库迁移的本地数据库。
 * @param workspace - 底座默认工作区的规范目录。
 */
export function exportLegacy(database: HuaDb, workspace: string): void {
  if (!isAbsolute(workspace) || !lstatSync(workspace).isDirectory()) {
    throw new HarnessError('请检查默认工作区目录。', 'HUA_KNOWLEDGE_WORKSPACE')
  }
  const root = join(workspace, directory)
  database.transaction(db => {
    const pending = db.all('SELECT id, name, export_name FROM knowledge_collections WHERE deleted_at IS NULL ORDER BY id')
    if (!pending.length) return
    ensureFolder(root)
    const used = new Set(readdirSync(root).map(key))
    for (const row of pending) {
      if (row.export_name !== null) used.add(key(String(row.export_name)))
    }
    for (const row of pending) {
      if (row.export_name !== null) continue
      const name = unique(used, safeName(String(row.name)))
      db.run('UPDATE knowledge_collections SET export_name = ? WHERE id = ?', [name, String(row.id)])
    }
  })
  database.transaction(db => {
    const collections = db.all('SELECT id, export_name FROM knowledge_collections WHERE deleted_at IS NULL ORDER BY id')
    if (collections.length) ensureFolder(root)
    for (const row of collections) {
      const name = String(row.export_name)
      if (!name || row.export_name === null || /[/\\:\p{Cc}]/u.test(name) || /^\./u.test(name)) {
        throw new HarnessError('知识库目录无效，原数据已保留。', 'HUA_KNOWLEDGE_DIRECTORY')
      }
      const folder = join(root, name)
      ensureFolder(folder)
      const used = new Set<string>()
      const entries = db.all(`SELECT name, CAST(body AS BLOB) AS body FROM knowledge_entries
        WHERE collection_id = ? AND deleted_at IS NULL ORDER BY id`, [String(row.id)])
      for (const entry of entries) {
        if (!(entry.body instanceof Uint8Array)) throw new HarnessError('资料正文无效，原数据已保留。', 'HUA_KNOWLEDGE_BODY')
        exportEntry(folder, used, String(entry.name), entry.body)
      }
    }
    db.exec(`
      DELETE FROM cloud_outbox WHERE entity_type IN ('knowledge_collection', 'knowledge_entry');
      DELETE FROM knowledge_entries;
      DELETE FROM knowledge_collections;
    `)
  })
}
