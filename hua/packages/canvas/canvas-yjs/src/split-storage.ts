/** 小批次随库保存。长文撤销文件独立于会被压缩的 Yjs 增量。 */
import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN, uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { invalidOperation } from './operations.ts'

const reference = z.object({ file: z.string().regex(UUID_V7_PATTERN), sha256: z.string().regex(/^[a-f0-9]{64}$/u) })

/** 按 UTF-8 字节核对原文和撤销文件。 */
export const hash = (text: string) => createHash('sha256').update(text).digest('hex')

function directory(db: SqliteSession): string {
  const path = db.get("SELECT file FROM pragma_database_list WHERE name='main'")?.file
  if (typeof path !== 'string' || !path) throw invalidOperation('找不到保存拆分撤销记录的数据库路径')
  return path + '.canvas-splits'
}

/** 文件先落盘再提交引用。只有本次独占创建的文件可以在事务回滚时删除。 */
export class SplitFiles {
  readonly #created: string[] = []

  store(db: SqliteSession, json: string): string {
    if (Buffer.byteLength(json) <= 64 * 1024) return json
    const dir = directory(db)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = uuidv7()
    const path = join(dir, file + '.json')
    const fd = openSync(path, 'wx', 0o600)
    this.#created.push(path)
    try {
      writeFileSync(fd, json)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    return JSON.stringify({ file, sha256: hash(json) })
  }

  rollback(): void {
    for (const path of this.#created) rmSync(path, { force: true })
  }
}

/** v9 的内联记录仍能读取，外置记录须先核对全文摘要。 */
export function loadEntries(db: SqliteSession, json: string): unknown {
  const value: unknown = JSON.parse(json)
  if (Array.isArray(value)) return value
  const { file, sha256 } = reference.parse(value)
  const body = readFileSync(join(directory(db), file + '.json'), 'utf8')
  if (hash(body) !== sha256) throw invalidOperation('拆分撤销记录已损坏，请恢复原文件后再试')
  return JSON.parse(body)
}
