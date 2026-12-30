/** 拖入的文件夹按层次导入，每个同名项由 Host 分配新名称。 */
import type { CollectionId } from '@hua/knowledge/types'
import { decodeText } from './text.ts'
import type { KnowledgeActions, KnowledgeTranslate } from './types.ts'

/** 浏览器的拖放内容只在 drop 回调内可取，异步读取前保留入口。 */
export type Source = File | FileSystemEntry

/** @param data - 拖入的数据。 @returns 文件和可递归读取的目录。 */
export function dropped(data: DataTransfer): Source[] {
  const items = Array.from(data.items).filter(item => item.kind === 'file')
  if (!items.length) return Array.from(data.files)
  return items.flatMap(item => {
    const source = item.webkitGetAsEntry() ?? item.getAsFile()
    return source ? [source] : []
  })
}

/** @param actions - 文件操作。 @param libraryId - 目标库。 @param folder - 目标目录。 @param sources - 导入项。 @param t - 提示文案。 @returns 文件路径与分项失败提示。 */
export async function importSources(actions: KnowledgeActions, libraryId: CollectionId, folder: string, sources: readonly Source[], t: KnowledgeTranslate) {
  const created: string[] = []
  const failures: string[] = []
  const scope = { libraryId }
  const visit = async (parent: string, source: Source): Promise<void> => {
    try {
      if ('isDirectory' in source && source.isDirectory) {
        const reader = (source as FileSystemDirectoryEntry).createReader()
        const path = await actions.create(scope, { kind: 'folder', folder: parent, name: source.name, keepBoth: true })
        for (;;) {
          const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => { reader.readEntries(resolve, reject) })
          if (!entries.length) return
          for (const child of entries) await visit(path, child)
        }
      }
      const file = 'isFile' in source
        ? await new Promise<File>((resolve, reject) => { (source as FileSystemFileEntry).file(resolve, reject) }) : source
      const text = /\.(?:md|markdown|txt)$/iu.test(file.name) ? decodeText(new Uint8Array(await file.arrayBuffer())) : undefined
      if (text === undefined) failures.push(file.name)
      else created.push(await actions.create(scope, {
        kind: 'file', folder: parent, name: file.name.replace(/\.markdown$/iu, '.md'), text, keepBoth: true,
      }))
    } catch (_error) {
      // 失败的项单独报告，继续处理同级文件。
      failures.push(source.name)
    }
  }
  for (const source of sources) await visit(folder, source)
  const names = failures.join('、')
  const message = !failures.length ? t('imported', { count: created.length })
    : created.length ? t('importPartial', { count: created.length, names }) : t('importFailed', { names })
  return { created, message }
}
