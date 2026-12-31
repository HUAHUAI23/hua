/** 桌面主进程只在用户确认后保留整份旧数据，不能加载 Host 插件。 */
import { lstatSync, mkdirSync, realpathSync, renameSync, rmdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { tryRestartLock } from './data-lock.ts'
import { dataVersionStatus } from './data-version.ts'

type RestartResult = { status: 'ready' | 'busy' | 'changed' } | { status: 'failed' | 'preserved'; reason: string }

/**
 * @param home - 桌面版解析后的专用数据目录。
 * @returns 确认页显示的保留位置和确认后的操作。旧目录一旦改名成功，后续失败也不会覆盖或移除它。
 */
export function planDataRestart(home: string): { archive: string; run: () => RestartResult } {
  const timestamp = new Date().toISOString().replaceAll(':', '-')
  const container = join(dirname(home), `Hua-${timestamp}`)
  const archive = join(container, basename(home))
  const path = join(home, 'hua.db')
  return {
    archive,
    run() {
      let moved = false
      try {
        if (!lstatSync(home).isDirectory() || dirname(home) === home || realpathSync(home) === realpathSync(homedir())) {
          return { status: 'changed' }
        }
        const lock = tryRestartLock(realpathSync(home))
        if (!lock) return { status: 'busy' }
        try {
          try {
            if (!lstatSync(path).isFile() || dataVersionStatus(path) !== 'incompatible') return { status: 'changed' }
          } finally {
            lock.release()
          }
          // 独占创建父目录，避免 rename 在同名目录为空时覆盖它。
          mkdirSync(container, { mode: 0o700 })
          try {
            renameSync(home, archive)
          } catch (error) {
            try {
              rmdirSync(container)
            } catch (_cleanupError) {
              // 仅清理本次创建且仍为空的目录。失败时保留现场，向用户报告改名原因。
            }
            throw error
          }
          moved = true
          // 同时启动的进程可能先建出空目录。它取不到目录外的锁，不会打开数据库，直接沿用。同名文件仍会报错。
          mkdirSync(home, { recursive: true, mode: 0o700 })
        } finally {
          lock.guard.close()
        }
        return { status: 'ready' }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { status: moved ? 'preserved' : 'failed', reason }
      }
    },
  }
}
