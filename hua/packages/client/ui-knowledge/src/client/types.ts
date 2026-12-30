/** 页面组件与插件入口之间的接口。 */
import type { ProjectId } from '@hua/ids'
import type { CanvasListValue } from '@hua/canvas-yjs/types'
import type {
  CollectionId, KnowledgeLibrary, LibraryInput, KnowledgeDeleted, KnowledgeDraft, KnowledgeMatches, KnowledgeSaved, KnowledgeScope, KnowledgeText, KnowledgeTree, KnowledgeVersion,
} from '@hua/knowledge/types'
import type { KnowledgeLocaleKey } from './locales.ts'

/** 本页的翻译函数。 */
export type KnowledgeTranslate = (key: KnowledgeLocaleKey, params?: Record<string, string | number>) => string

/** Host 操作。失败时抛出带 code 的错误。 */
export interface KnowledgeActions {
  readonly onWorkspaceChange?: (changed: () => void) => () => void
  readonly workspaces: () => Promise<Pick<CanvasListValue, 'currentProjectId' | 'workspaces'>>
  readonly libraries: () => Promise<readonly KnowledgeLibrary[]>
  readonly createLibrary: (input: LibraryInput) => Promise<KnowledgeLibrary>
  readonly references: (id: ProjectId) => Promise<readonly { libraryId: CollectionId; enabled: boolean }[]>
  readonly reference: (id: ProjectId, library: CollectionId, enabled: boolean) => Promise<void>
  readonly pinned: (library: CollectionId) => Promise<readonly string[]>
  readonly setAlways: (library: CollectionId, path: string, enabled: boolean) => Promise<void>
  readonly list: (scope: KnowledgeScope) => Promise<KnowledgeTree>
  readonly opening: (library: CollectionId, path: string, signal: AbortSignal) => Promise<string>
  readonly read: (scope: KnowledgeScope, path: string) => Promise<KnowledgeText>
  readonly write: (scope: KnowledgeScope, path: string, text: string, version: KnowledgeVersion | null) => Promise<KnowledgeSaved>
  readonly create: (scope: KnowledgeScope, draft: KnowledgeDraft) => Promise<string>
  readonly move: (scope: KnowledgeScope, path: string, target: string) => Promise<void>
  readonly remove: (scope: KnowledgeScope, path: string) => Promise<KnowledgeDeleted>
  readonly listDeleted: (scope: KnowledgeScope) => Promise<readonly KnowledgeDeleted[]>
  readonly restore: (scope: KnowledgeScope, path: string) => Promise<string>
  readonly search: (scope: KnowledgeScope, query: string, signal: AbortSignal) => Promise<KnowledgeMatches>
  /** 监听文件夹变化，返回停止函数。 */
  readonly watch: (scope: KnowledgeScope, changed: () => void) => () => void
  /** 离开本页前先处理未保存的修改。 */
  readonly deferLeave: (prompt: (resume: () => void) => void) => () => void
}

const messages: Readonly<Record<string, KnowledgeLocaleKey>> = {
  'knowledge/workspace-unavailable': 'errorWorkspace',
  'knowledge/invalid-path': 'errorPath',
  'knowledge/invalid-name': 'errorName',
  'knowledge/exists': 'errorExists',
  'knowledge/missing': 'errorMissing',
  'knowledge/not-text': 'errorNotText',
  'knowledge/too-large': 'errorTooLarge',
}

/**
 * @param error - 操作失败的原因。
 * @returns 稳定的错误代码。
 */
export function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * @param error - 操作失败的原因。
 * @returns 说明原因和处理办法的文案。
 */
export function errorKey(error: unknown): KnowledgeLocaleKey {
  return messages[errorCode(error) ?? ''] ?? 'errorUnknown'
}
