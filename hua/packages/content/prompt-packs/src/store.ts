/** 包、模块及本机生效选择。调用方在同一 SQLite 事务内完成版本检查和写入。 */
import type { SqliteRow, SqliteSession } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { PromptPackError } from './contract.ts'
import { promptPackIndex } from './generated.ts'
import { digest } from './loader.ts'
import { drafts, parse } from './package-data.ts'
import {
  promptChainKeys, promptLocales, type PromptChainKey, type PromptLocale, type PromptModuleDraft,
  type PromptModuleState, type PromptPackage, type PromptPackageInfo,
} from './types.ts'

export const builtinId = 'builtin'
export const personal = { name: '我的提示词', description: '' }

function invalid(): never {
  throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid()
}

function integer(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : invalid()
}

export function selection(db: SqliteSession) {
  const row = db.get('SELECT package_id, rev FROM prompt_selection')
  if (!row) return invalid()
  return { id: row.package_id === null ? builtinId : text(row.package_id), rev: integer(row.rev) }
}

export function select(db: SqliteSession, id: string) {
  db.run('UPDATE prompt_selection SET package_id=?, rev=rev+1, updated_at=?', [id === builtinId ? null : id, Date.now()])
}

const builtinCount = promptLocales.reduce((count, locale) => count +
  promptChainKeys.reduce((sum, chain) => sum + promptPackIndex[locale][chain].order.length, 0), 0)

export function packages(db: SqliteSession, active: string, id?: string): PromptPackage[] {
  const items: PromptPackage[] = []
  if (id === undefined || id === builtinId) {
    items.push({
      id: builtinId, name: '内置提示词', description: '', builtin: true,
      active: active === builtinId, rev: 0, moduleCount: builtinCount,
    })
  }
  if (id !== builtinId) {
    const rows = db.all(`SELECT p.id, p.name, p.description, p.rev,
      (SELECT count(*) FROM prompt_modules m WHERE m.package_id=p.id AND m.deleted_at IS NULL) AS total
      FROM prompt_packages p WHERE p.deleted_at IS NULL AND (? IS NULL OR p.id=?) ORDER BY p.created_at,p.id`,
    [id ?? null, id ?? null])
    for (const row of rows) {
      items.push({
        id: text(row.id), name: text(row.name), description: text(row.description), rev: integer(row.rev),
        active: active === row.id, builtin: false, moduleCount: integer(row.total),
      })
    }
  }
  return items
}

export function find(db: SqliteSession, id: string): PromptPackage {
  const pack = packages(db, selection(db).id, id)[0]
  if (!pack) throw new PromptPackError('HUA_PROMPT_PACK_NOT_FOUND')
  return pack
}

export function checkRev(actual: number | null, expected: number | null) {
  if (actual !== expected) throw new PromptPackError('HUA_PROMPT_PACK_REV_CONFLICT', actual)
}

export function editable(id: string) {
  if (id === builtinId) throw new PromptPackError('HUA_PROMPT_PACK_FORBIDDEN')
}

export function readModules(db: SqliteSession, id: string, chain: PromptChainKey, locale: PromptLocale): PromptModuleState[] {
  parse(z.enum(promptChainKeys), chain)
  parse(z.enum(promptLocales), locale)
  const pack = promptPackIndex[locale][chain]
  if (id === builtinId) return pack.order.map(key => ({ ...(pack.byKey[key] ?? invalid()), source: 'default', rev: null }))
  const rows = db.all(`SELECT * FROM prompt_modules WHERE package_id=? AND chain_key=? AND locale=?
    AND deleted_at IS NULL ORDER BY ordinal`, [id, chain, locale])
  const items = rows.map((row, index) => {
    if (row.ordinal !== index) return invalid()
    return { key: text(row.module_key), name: text(row.name), content: text(row.content), isEnabled: row.enabled === 1 }
  })
  if (!drafts.safeParse(items).success) return invalid()
  return items.map((item, index) => {
    const original = pack.byKey[item.key]
    const rev = (rows[index] ?? invalid()).edit_rev
    return {
      ...item, digest: digest(item.content), rev: rev === null ? null : integer(rev),
      source: original?.name === item.name && original.content === item.content && original.isEnabled === item.isEnabled
        ? 'default' : 'override',
    }
  })
}

export function insert(db: SqliteSession, info: PromptPackageInfo) {
  const id = uuidv7()
  db.writeSyncable('prompt_packages', { id, name: info.name, description: info.description })
  return id
}

function writeModule(db: SqliteSession, id: string, chain: PromptChainKey, locale: PromptLocale,
  item: PromptModuleDraft, ordinal: number, rev: number | null, rowId = uuidv7()) {
  db.writeSyncable('prompt_modules', {
    id: rowId, package_id: id, chain_key: chain, locale, module_key: item.key ?? uuidv7(),
    ordinal, name: item.name, content: item.content, enabled: item.isEnabled ? 1 : 0, edit_rev: rev,
  })
}

/** 对既有键更新、删除；无键的新模块由 Host 分配键。 */
export function replace(db: SqliteSession, id: string, chain: PromptChainKey, locale: PromptLocale,
  items: readonly PromptModuleDraft[]) {
  const rows = db.all(`SELECT * FROM prompt_modules WHERE package_id=? AND chain_key=? AND locale=?
    AND deleted_at IS NULL`, [id, chain, locale])
  const remaining = new Map(rows.map(row => [text(row.module_key), row]))
  for (const [index, item] of items.entries()) {
    const row = item.key ? remaining.get(item.key) : undefined
    if (item.key && !row) throw new PromptPackError('HUA_PROMPT_PACK_MODULE_NOT_FOUND')
    if (row) {
      remaining.delete(text(row.module_key))
      if (row.ordinal === index && row.name === item.name && row.content === item.content && (row.enabled === 1) === item.isEnabled) continue
    }
    writeModule(db, id, chain, locale, item, index, integer(row?.edit_rev ?? 0) + 1, row ? text(row.id) : undefined)
  }
  for (const row of remaining.values()) db.writeSyncable('prompt_modules', { id: text(row.id), deleted: true })
  db.writeSyncable('prompt_packages', { id })
}

export function copy(db: SqliteSession, source: string, info: PromptPackageInfo, legacy: SqliteRow[] = []) {
  const id = insert(db, info)
  for (const chain of promptChainKeys) {
    for (const locale of promptLocales) {
      const items = readModules(db, source, chain, locale)
      for (const [index, item] of items.entries()) {
        const row = legacy.find(r => r.chain_key === chain && r.locale === locale && r.module_key === item.key)
        if (row) {
          legacy.splice(legacy.indexOf(row), 1)
          writeModule(db, id, chain, locale, { ...item, content: text(row.content), isEnabled: row.enabled === 1 },
            index, integer(row.rev), text(row.id))
        } else {
          writeModule(db, id, chain, locale, item, index, item.rev)
        }
      }
    }
  }
  if (legacy.length) invalid()
  return id
}

/** 选择行和旧覆盖在一次事务中落库。即使删除了迁移包，重启也不会重复导入。 */
export function migrateOverrides(db: SqliteSession) {
  if (db.get('SELECT id FROM prompt_selection')) return
  const rows = db.all('SELECT * FROM prompt_modules WHERE package_id IS NULL AND deleted_at IS NULL')
  const id = rows.length ? copy(db, builtinId, personal, rows) : null
  const now = Date.now()
  db.run('INSERT INTO prompt_selection VALUES (?,1,?,1,?,?)', [uuidv7(), id, now, now])
}
