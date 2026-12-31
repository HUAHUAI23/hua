/** 桌面主进程只在用户确认后保留整份旧数据，不能加载 Host 插件。 */
import { lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { tryDataLock } from './data-lock.ts'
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
        const lock = tryDataLock(path, 'desktop', false)
        if (!lock.release) return { status: 'busy' }
        try {
          if (!lstatSync(path).isFile() || dataVersionStatus(path) !== 'incompatible') return { status: 'changed' }
          // 独占创建父目录，避免 rename 在同名目录为空时覆盖它。
          mkdirSync(container, { mode: 0o700 })
          renameSync(home, archive)
          moved = true
          mkdirSync(home, { mode: 0o700 })
        } finally {
          lock.release(moved)
        }
        return { status: 'ready' }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { status: moved ? 'preserved' : 'failed', reason }
      }
    },
  }
}
