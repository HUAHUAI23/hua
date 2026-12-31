/** 数据目录独占锁：同一时间只有一个进程可以打开 `hua.db`。 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

function tryExclusive(path: string): DatabaseSync | undefined {
  const connection = new DatabaseSync(path)
  try {
    connection.exec('PRAGMA journal_mode = MEMORY; PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    return connection
  } catch (error) {
    connection.close()
    if (error instanceof Error && 'errcode' in error && Number(error.errcode) % 256 === SQLITE_BUSY) return undefined
    throw error
  }
}

type DataLock = { readonly release: () => void } | { readonly release?: undefined; readonly holder: DataHolder | undefined }

function restartPath(home: string): string {
  return join(dirname(home), `.${basename(home)}.restart.lock`)
}

/**
 * @param home - 要改名的真实目录。
 * @returns 占用时返回空。成功后先释放目录内的锁，再改名，最后关闭目录外的连接。
 */
export function tryRestartLock(home: string) {
  const guard = tryExclusive(restartPath(home))
  if (!guard) return undefined
  try {
    const lock = claim(join(home, 'hua.db.lock'), 'desktop', false)
    if (lock.release) return { guard, release: lock.release }
  } catch (error) {
    guard.close()
    throw error
  }
  guard.close()
  return undefined
}

/**
 * 立即尝试取得数据库的独占锁。进程退出或崩溃时系统释放锁。
 * @param databasePath - `hua.db` 的完整路径。
 * @param program - 当前程序，供被拒绝的一方显示。
 * @returns 成功时返回可重复调用的释放函数。占用信息缺失或无效时 holder 为空。
 */
export function tryDataLock(databasePath: string, program: DataProgram): DataLock {
  const home = resolveLockHome(dirname(databasePath))
  const path = join(home, `${basename(databasePath)}.lock`)
  const gate = restartPath(home)
  // 首次恢复之前不要求普通启动有权在数据目录外创建文件。
  if (!lstatSync(gate, { throwIfNoEntry: false })) {
    const lock = claim(path, program, true)
    if (!lock.release) return lock
    // 若首次恢复恰好创建了外锁，原锁文件可能已随旧目录移走，必须重新取锁。
    try {
      if (!lstatSync(gate, { throwIfNoEntry: false })) return lock
    } catch (error) {
      lock.release()
      throw error
    }
    lock.release()
  }
  const guard = tryExclusive(gate)
  if (!guard) return { holder: undefined }
  try {
    return claim(path, program, true)
  } finally {
    guard.close()
  }
}

// 改名到重建之间，原目录暂时不存在。先定位外锁，取锁前不能抢建这个目录。
function resolveLockHome(home: string): string {
  if (lstatSync(home, { throwIfNoEntry: false })) return realpathSync(home)
  const parent = dirname(home)
  mkdirSync(parent, { recursive: true })
  return join(realpathSync(parent), basename(home))
}

function claim(path: string, program: DataProgram, shared: boolean): DataLock {
  const infoPath = `${path}.json`
  let held = heldByProcess.get(path)
  if (held && !shared) return { holder: readHolder(infoPath) }
  if (held === undefined) {
    if (shared) mkdirSync(dirname(path), { recursive: true })
    const connection = tryExclusive(path)
    if (!connection) return { holder: readHolder(infoPath) }
    held = { connection, users: 0 }
    heldByProcess.set(path, held)
    writeHolder(infoPath, { program, pid: process.pid })
  }
  const lock = held
  lock.users += 1
  let released = false
  return {
    release() {
      if (released) return
      released = true
      lock.users -= 1
      if (lock.users > 0) return
      heldByProcess.delete(path)
      try {
        rmSync(infoPath, { force: true })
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
