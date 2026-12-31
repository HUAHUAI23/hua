import { lstatSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

/** 开发期直接修改已发布的表结构或移除持久化字段时递增。无标记的测试库属于初始版本。 */
export const DATA_VERSION = 1

/**
 * 调用方持有数据目录锁。只有数据库文件不存在时才允许初始化版本号。
 * @param path - 本机数据库文件。
 * @returns 当前版本、尚未建库或不兼容。读取失败交由启动恢复流程处理。
 */
export function dataVersionStatus(path: string): 'new' | 'current' | 'incompatible' | 'newer' {
  if (!lstatSync(path, { throwIfNoEntry: false })) return 'new'
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hua_meta'").get()) return 'incompatible'
    const value = database.prepare("SELECT value FROM hua_meta WHERE key='data_version'").get()?.value
    if (value === String(DATA_VERSION)) return 'current'
    return typeof value === 'string' && Number(value) > DATA_VERSION ? 'newer' : 'incompatible'
  } finally {
    database.close()
  }
}
