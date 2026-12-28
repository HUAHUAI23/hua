/** 资料的编码、换行和名称处理。 */
import type { KnowledgeEntry } from '@hua/knowledge/types'
import { diffArrays } from 'diff'

/** 知识库文件夹在工作区中的名称，也是目录树的根路径。 */
export const ROOT = '知识库'

/** 显示目录用的树节点。 */
export interface KnowledgeNode extends KnowledgeEntry {
  readonly children: readonly KnowledgeNode[]
}

/**
 * @param path - 以正斜杠分隔的路径。
 * @returns 最后一级名称。
 */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * @param path - 以正斜杠分隔的路径。
 * @returns 上级文件夹的路径。
 */
export function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

/**
 * @param path - 资料路径。
 * @returns 扩展名，包含点。文件夹返回空字符串。
 */
export function extensionOf(path: string): string {
  return /\.(?:md|txt)$/iu.exec(path)?.[0] ?? ''
}

/**
 * @param path - 资料路径。
 * @returns 不含扩展名的名称。
 */
export function titleOf(path: string): string {
  const name = baseName(path)
  return name.slice(0, name.length - extensionOf(name).length)
}

/**
 * 移动文件夹后，换算其中资料的新路径。
 * @param path - 原路径。
 * @param from - 被移动的资料或文件夹。
 * @param to - 移动后的位置。
 * @returns 新路径，不受影响时返回原路径。
 */
export function movedPath(path: string, from: string, to: string): string {
  return path === from || path.startsWith(from + '/') ? to + path.slice(from.length) : path
}

/**
 * @param entries - Host 返回的平铺目录。
 * @returns 嵌套目录，文件夹在前，同类按名称排序。
 */
export function buildTree(entries: readonly KnowledgeEntry[]): readonly KnowledgeNode[] {
  const groups = Map.groupBy(entries, entry => folderOf(entry.path))
  const order = new Intl.Collator(undefined, { numeric: true })
  const level = (folder: string): readonly KnowledgeNode[] => (groups.get(folder) ?? [])
    .toSorted((a, b) => a.kind === b.kind ? order.compare(baseName(a.path), baseName(b.path)) : a.kind === 'folder' ? -1 : 1)
    .map(entry => ({ ...entry, children: entry.kind === 'folder' ? level(entry.path) : [] }))
  return level(ROOT)
}

/**
 * 输入框只使用 `\n`，编辑前统一换行并去掉 BOM。
 * @param raw - 磁盘上的正文。
 * @returns 输入框中的正文。
 */
export function toEditor(raw: string): string {
  return raw.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
}

/** 单次保存改动的行数超过此值时不再逐行对照。 */
const MAX_LINE_CHANGES = 2000

/**
 * 将编辑结果写回原来的 BOM 与换行。未改动的行保留各自的换行，新增和改动的行使用出现最多的一种。
 * @param raw - 编辑所依据的磁盘正文。
 * @param value - 输入框中的正文。
 * @returns 要保存的正文。
 */
export function toFile(raw: string, value: string): string {
  if (toEditor(raw) === value) return raw
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const endings = raw.match(/\r\n|\r|\n/gu) ?? []
  const kinds = new Map<string, number>()
  for (const ending of endings) kinds.set(ending, (kinds.get(ending) ?? 0) + 1)
  if (!kinds.has('\r\n') && !kinds.has('\r')) return bom + value
  const main = [...kinds].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? '\n'
  if (kinds.size === 1) return bom + value.replaceAll('\n', main)
  const after = value.split('\n')
  const sources: (number | undefined)[] = []
  let source = 0
  const changes = diffArrays(toEditor(raw).split('\n'), after, { maxEditLength: MAX_LINE_CHANGES }) ?? []
  for (const { added, removed, count } of changes) {
    if (!removed) for (let index = 0; index < count; index++) sources.push(added ? undefined : source + index)
    if (!added) source += count
  }
  return bom + after.map((line, index) => {
    if (index === after.length - 1) return line
    return line + (endings[sources[index] ?? -1] ?? main)
  }).join('')
}

/**
 * 导入的文本统一保存为 UTF-8。依次尝试 Unicode 标记、UTF-8 和简体中文编码。
 * @param bytes - 文件原始内容。
 * @returns 正文。不是文本时返回 undefined。
 */
export function decodeText(bytes: Uint8Array): string | undefined {
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined
  for (const encoding of marked ? [marked] : ['utf-8', 'gb18030']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
      return text.includes('\0') ? undefined : text
    } catch (_error) {
      // 不符合这种编码，继续尝试下一种。
    }
  }
  return undefined
}
