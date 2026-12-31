/** 数据目录独占锁：同一时间只有一个进程可以打开 `hua.db`。 */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** 可以独占数据目录的程序：桌面版、`dsh hua-run` 命令行，或 `dsh hua` 浏览器界面。 */
export const DATA_PROGRAMS = ['desktop', 'cli', 'web'] as const
export type DataProgram = typeof DATA_PROGRAMS[number]

/** 占用者自己登记的信息，只用于提示，不参与加锁判断。 */
export interface DataHolder {
  readonly program: DataProgram
  readonly pid: number
}

interface HeldLock {
  readonly connection: DatabaseSync
  users: number
}

/** 锁属于进程。升级数据库和 `hua-db` 插件在同一进程内先后取得时共用一把锁。 */
const heldByProcess = new Map<string, HeldLock>()

const SQLITE_BUSY = 5

/**
 * 立即尝试取得数据库的独占锁。锁由系统持有，进程退出或崩溃时释放，不会留下需要清理的状态。
 * @param databasePath - `hua.db` 的完整路径，锁文件是同目录的 `hua.db.lock`。
 * @param program - 当前程序，供被拒绝的一方显示。
 * @param shared - 改名要求独占，不能与同进程已打开的数据库共享。
 * @returns 成功时返回可重复调用的释放函数。目录已改名时传入 true，避免清理新目录的占用提示。被其他进程占用时返回占用者，信息缺失或无效时 `holder` 为空。
 * @throws 目录或锁文件无法打开时抛出原始错误。
 */
export function tryDataLock(databasePath: string, program: DataProgram, shared = true):
  { readonly release: (moved?: boolean) => void } | { readonly release?: undefined; readonly holder: DataHolder | undefined } {
  mkdirSync(dirname(databasePath), { recursive: true })
  // 同一目录可能经符号链接传入，进程内按真实路径识别。
  const path = join(realpathSync(dirname(databasePath)), `${basename(databasePath)}.lock`)
  const infoPath = `${path}.json`
  let held = heldByProcess.get(path)
  if (held && !shared) return { holder: readHolder(infoPath) }
  if (held === undefined) {
    const connection = new DatabaseSync(path)
    try {
      // 锁文件不保存内容，不需要在磁盘上留下回滚日志。
      connection.exec('PRAGMA journal_mode = MEMORY; PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    } catch (error) {
      connection.close()
      if (error instanceof Error && 'errcode' in error && Number(error.errcode) % 256 === SQLITE_BUSY) {
        return { holder: readHolder(infoPath) }
      }
      throw error
    }
    held = { connection, users: 0 }
    heldByProcess.set(path, held)
    writeHolder(infoPath, { program, pid: process.pid })
  }
  const lock = held
  lock.users += 1
  let released = false
  return {
    release(moved = false) {
      if (released) return
      released = true
      lock.users -= 1
      if (lock.users > 0) return
      heldByProcess.delete(path)
      try {
        if (!moved) rmSync(infoPath, { force: true })
      } finally {
        lock.connection.close()
      }
    },
  }
}

function writeHolder(path: string, holder: DataHolder): void {
  try {
    writeFileSync(path, JSON.stringify(holder), { mode: 0o600 })
  } catch (_error) {
    // 磁盘已满时仍要能启动并进入恢复流程，占用提示退回不指明程序的说法。
  }
}

function readHolder(path: string): DataHolder | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof value !== 'object' || value === null || !('program' in value) || !('pid' in value)) return undefined
    const program = DATA_PROGRAMS.find(candidate => candidate === value.program)
    return program === undefined || !Number.isSafeInteger(value.pid) ? undefined : { program, pid: Number(value.pid) }
  } catch (_error) {
    // 占用者可能还没写完，或磁盘已满时没有写入。
    return undefined
  }
}
