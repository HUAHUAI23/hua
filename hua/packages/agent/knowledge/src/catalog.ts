/** 资料清单只读取目录项，正文由工作区文件工具按需读取。 */
import { lstat, opendir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

export const directory = '知识库'

export interface Catalog {
  readonly files: readonly { title: string; path: string }[]
  readonly truncated: boolean
}

/** 目录中的一项。path 相对于工作区，统一用正斜杠。 */
export interface KnowledgeEntry {
  readonly path: string
  readonly kind: 'folder' | 'file'
}

/** 界面、清单和搜索都只处理这两种文本。 */
export const textFile = /\.(?:md|txt)$/iu

/**
 * 按层遍历知识库，跳过符号链接、不支持的文件和以点开头的目录项。
 * @param workspace - 本地工作区绝对路径。
 * @param scanLimit - 目录项遍历上限，包含不支持的文件和空目录。
 * @param signal - 取消信号。
 * @yields 文件夹和资料。
 * @returns 是否因达到上限而未遍历完。
 */
export async function* walk(workspace: string, scanLimit: number, signal: AbortSignal): AsyncGenerator<KnowledgeEntry, boolean> {
  if (!isAbsolute(workspace)) throw new TypeError('工作区需要绝对路径')
  const pending = [directory]
  let scanned = 0
  for (const folder of pending) {
    signal.throwIfAborted()
    const path = join(workspace, folder)
    const info = await lstat(path).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    })
    if (!info?.isDirectory()) continue
    for await (const item of await opendir(path)) {
      signal.throwIfAborted()
      if (++scanned > scanLimit) return true
      if (item.name.startsWith('.')) continue
      const relative = folder + '/' + item.name
      if (item.isDirectory()) {
        pending.push(relative)
        yield { path: relative, kind: 'folder' }
      } else if (item.isFile() && textFile.test(item.name)) yield { path: relative, kind: 'file' }
    }
  }
  return false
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
  const entries = walk(workspace, scanLimit, signal)
  let truncated = false
  for (;;) {
    const next = await entries.next()
    if (next.done) {
      truncated = next.value
      break
    }
    if (next.value.kind === 'folder') continue
    if (files.length === limit) {
      await entries.return(true)
      truncated = true
      break
    }
    const { path } = next.value
    files.push({ title: path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.')), path })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, truncated }
}
