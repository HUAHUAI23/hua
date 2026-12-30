/** 知识库文件操作的公开类型与引用范围。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import type { ScriptId } from '@hua/contracts'
import type { ProjectId } from '@hua/ids'

/** UUIDv7 of a local collection. */
export type CollectionId = Branded<'HuaKnowledgeCollectionId'>
/** 一次交接新增的工作区引用共用此标识，撤销时不能影响其他引用。 */
export type KnowledgeHandoffId = Branded<'HuaKnowledgeHandoffId'>
/** 历史会话中使用的资料标识。 */
export type EntryId = Branded<'HuaKnowledgeEntryId'>

/** 读取时文件的版本，保存时用于判断文件是否已被其他程序修改。 */
export type KnowledgeVersion = Branded<'HuaKnowledgeVersion'>

/** 独立的本地知识库。封面用本地图片引用或图标表示。 */
export interface KnowledgeLibrary {
  readonly id: CollectionId
  readonly source: 'local'
  readonly name: string
  readonly cover: string
  readonly description: string
  readonly deletedAt: number | null
}

/** 可编辑的知识库信息。 */
export interface LibraryInput {
  readonly name: string
  readonly cover?: string
  readonly description?: string
}

/** 对话引用可覆盖工作区默认值，作品单独引用。 */
export type KnowledgeOwner =
  | { readonly kind: 'workspace'; readonly id: ProjectId }
  | { readonly kind: 'work'; readonly id: ScriptId }
  | { readonly kind: 'conversation'; readonly id: SessionId }

/** Host 从会话头追溯发起对话，再计算引用范围。 */
export type KnowledgeSession = Pick<SessionHeader, 'id' | 'cwd' | 'parentSession' | 'origin'>

/** 文件操作优先指定知识库。工作区页面使用该工作区的首个默认库。 */
export type KnowledgeScope = { readonly libraryId: CollectionId } | { readonly projectId: ProjectId }

/** 续读时携带上一段的版本，可限制本次读取的 UTF-16 长度。 */
export interface PassageRequest {
  readonly start?: number
  readonly limit?: number
  readonly version?: KnowledgeVersion
}

/** 知识库、资料相对路径和原文中的 UTF-16 半开区间。 */
export interface KnowledgePassage {
  readonly libraryId: CollectionId
  readonly path: string
  readonly version: KnowledgeVersion
  readonly start: number
  readonly end: number
  readonly text: string
  readonly relevance: number
}

/** 知识库中的一项。path 相对于库目录，统一用正斜杠，以「知识库/」开头。 */
export interface KnowledgeEntry {
  readonly path: string
  readonly kind: 'folder' | 'file'
}

/** 知识库目录。truncated 表示目录项过多，未全部列出。 */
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
  readonly passage: KnowledgePassage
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

/** 界面和助手共用的文件操作。所有路径都相对于库目录。 */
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
  trash(scope: KnowledgeScope, path: string): Promise<KnowledgeDeleted>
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
    'knowledge/invalid-range': Record<string, never>
    'knowledge/stale': Record<string, never>
    'knowledge/invalid-path': Record<string, never>
    'knowledge/invalid-name': Record<string, never>
    'knowledge/exists': Record<string, never>
    'knowledge/missing': Record<string, never>
    'knowledge/not-text': Record<string, never>
    'knowledge/too-large': { readonly limit: number }
    'knowledge/io': Record<string, never>
  }
}
