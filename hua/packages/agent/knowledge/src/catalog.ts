/** 资料清单只读取目录项，正文由工作区文件工具按需读取。 */
import { lstat, opendir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

export const directory = '知识库'

export interface Catalog {
  readonly files: readonly { title: string; path: string }[]
  readonly truncated: boolean
}

/**
 * @param workspace - 会话的本地工作区绝对路径。
 * @param limit - 最多列出的文件数。
 * @param scanLimit - 目录项遍历上限，包含不支持的文件和空目录。
 * @param signal - 当前步骤的取消信号。
 * @returns 相对于工作区的路径，统一用正斜杠，跳过符号链接。
 */
export async function listFiles(workspace: string, limit: number, scanLimit: number, signal: AbortSignal): Promise<Catalog> {
  const files: Catalog['files'][number][] = []
  const pending = [directory]
  let scanned = 0
  let truncated = false
  if (!isAbsolute(workspace)) throw new TypeError('工作区需要绝对路径')
  scan: for (const folder of pending) {
    signal.throwIfAborted()
    const path = join(workspace, folder)
    const info = await lstat(path).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    })
    if (!info?.isDirectory()) continue
    for await (const item of await opendir(path)) {
      signal.throwIfAborted()
      if (++scanned > scanLimit) {
        truncated = true
        break scan
      }
      const relative = folder + '/' + item.name
      if (item.isDirectory()) pending.push(relative)
      if (!item.isFile() || !/\.(?:md|txt)$/iu.test(item.name)) continue
      if (files.length === limit) {
        truncated = true
        break scan
      }
      files.push({ title: item.name.slice(0, item.name.lastIndexOf('.')) || item.name, path: relative })
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, truncated }
}
