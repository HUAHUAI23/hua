/** 知识库文件操作的公开类型，以及仅用于回放历史会话的集合与条目标识。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ProjectId } from '@hua/ids'

/** UUIDv7 of a local collection. */
export type CollectionId = Branded<'HuaKnowledgeCollectionId'>
/** UUIDv7 retained when the same source is updated. */
export type EntryId = Branded<'HuaKnowledgeEntryId'>

/** 读取时文件的版本，保存时用于判断文件是否已被其他程序修改。 */
export type KnowledgeVersion = Branded<'HuaKnowledgeVersion'>

/** 要操作的工作区，与画布列表中的 projectId 相同。 */
export interface KnowledgeScope {
  readonly projectId: ProjectId
}

/** 知识库中的一项。path 相对于工作区，统一用正斜杠，以「知识库/」开头。 */
export interface KnowledgeEntry {
  readonly path: string
  readonly kind: 'folder' | 'file'
}

/** 某个工作区的目录。truncated 表示目录项过多，未全部列出。 */
export interface KnowledgeTree {
  readonly entries: readonly KnowledgeEntry[]
  readonly truncated: boolean
}

/** 一份资料的全文，保留 BOM 与换行。 */
export interface KnowledgeText {
  readonly text: string
  readonly version: KnowledgeVersion
}

/** 文件已被其他程序修改时不写入，返回磁盘上的当前内容，已删除时为 null。 */
export type KnowledgeSaved =
  | { readonly status: 'saved'; readonly version: KnowledgeVersion }
  | { readonly status: 'conflict'; readonly current: KnowledgeText | null }

/** 新建资料或文件夹。同名时默认报错，keepBoth 改为在名称后追加序号。 */
export interface KnowledgeDraft {
  readonly kind: 'folder' | 'file'
  /** 所在文件夹的路径，根目录为「知识库」。 */
  readonly folder: string
  /** 资料名称可带 .md 或 .txt，省略时用 .md。 */
  readonly name: string
  readonly text?: string
  readonly keepBoth?: boolean
}

/** 名称或正文命中的资料。snippet 是正文中命中位置附近的一行。 */
export interface KnowledgeMatch {
  readonly path: string
  readonly snippet?: string
}

/** 搜索结果。truncated 表示命中过多或目录未扫描完。 */
export interface KnowledgeMatches {
  readonly items: readonly KnowledgeMatch[]
  readonly truncated: boolean
}

/** 已删除的一项。path 用于恢复，original 是删除前的位置。 */
export interface KnowledgeDeleted {
  readonly path: string
  readonly original: string
  readonly deletedAt: number
}

/** 界面对当前工作区「知识库」文件夹的操作。所有路径都相对于工作区。 */
export interface KnowledgeFiles {
  /** 列出文件夹和资料。 */
  list(scope: KnowledgeScope, signal: AbortSignal): Promise<KnowledgeTree>
  /** 读取一份资料的全文。 */
  read(scope: KnowledgeScope, path: string, signal: AbortSignal): Promise<KnowledgeText>
  /** 版本一致时保存。version 为 null 表示文件应不存在。 */
  write(scope: KnowledgeScope, path: string, text: string, version: KnowledgeVersion | null): Promise<KnowledgeSaved>
  /** 新建资料或文件夹，返回实际路径。 */
  create(scope: KnowledgeScope, draft: KnowledgeDraft): Promise<string>
  /** 移动或重命名，不覆盖已有文件。 */
  move(scope: KnowledgeScope, path: string, target: string): Promise<void>
  /** 移入知识库内的 .trash 文件夹，返回可恢复的记录。 */
  remove(scope: KnowledgeScope, path: string): Promise<KnowledgeDeleted>
  /** 列出可恢复的资料和文件夹，最近删除的在前。 */
  listDeleted(scope: KnowledgeScope): Promise<readonly KnowledgeDeleted[]>
  /** 恢复到原位置，原位置已被占用时追加序号，返回实际路径。 */
  restore(scope: KnowledgeScope, path: string): Promise<string>
  /** 按名称和正文搜索。 */
  search(scope: KnowledgeScope, query: string, signal: AbortSignal): Promise<KnowledgeMatches>
  /** 首帧表示监听已开始，之后每帧表示文件夹内容有变化。 */
  watch(scope: KnowledgeScope, signal: AbortSignal): AsyncIterable<{ readonly changed: boolean }>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'knowledge/workspace-unavailable': Record<string, never>
    'knowledge/invalid-path': Record<string, never>
    'knowledge/invalid-name': Record<string, never>
    'knowledge/exists': Record<string, never>
    'knowledge/missing': Record<string, never>
    'knowledge/not-text': Record<string, never>
    'knowledge/too-large': { readonly limit: number }
    'knowledge/io': Record<string, never>
  }
}
