/** Pure domain logic for chain prompt module editing, validation, and optimistic-revision conflict handling. */

import { promptChainKeys, promptLocales, type PromptChainKey, type PromptLocale, type SelectedPromptModule } from '@hua/prompt-packs/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Ordered CHN chain keys shown in the prompt settings selector. */
export const PROMPT_CHAIN_KEYS = promptChainKeys

/** Supported prompt pack locales shown in the prompt settings selector. */
export const PROMPT_LOCALES = promptLocales

/** Maximum trimmed prompt module content length enforced by `@hua/prompt-packs`. */
export const PROMPT_MODULE_MAX_CONTENT_LENGTH = 50_000

/** Read-only protocol layers that bookend the editable prompt modules during Host assembly. */
export const PROMPT_PROTOCOL_LAYERS = [
  {
    id: 'system',
    editable: false,
    titleKey: 'promptsProtocolSystemTitle',
    descriptionKey: 'promptsProtocolSystemDescription',
  },
  {
    id: 'output',
    editable: false,
    titleKey: 'promptsProtocolOutputTitle',
    descriptionKey: 'promptsProtocolOutputDescription',
  },
] as const

/** Local draft state for one editable prompt module. */
export interface PromptModuleDraft {
  readonly content: string
  readonly isEnabled: boolean
}

/** Conflict state recorded when a module changes on the Host while a local draft exists. */
export interface PromptModuleConflict {
  readonly latestServer?: SelectedPromptModule
  readonly missing?: boolean
}

/** Editor view model combining the latest Host state with local draft and conflict status. */
export interface PromptModuleEditorItem {
  readonly server: SelectedPromptModule
  readonly draft: PromptModuleDraft
  readonly conflict: PromptModuleConflict | null
  readonly errorKey: ModelsSettingsLocaleKey | null
  readonly saving: boolean
  readonly resetting: boolean
}

/** Validation failure kind for a prompt module draft. */
export type PromptModuleDraftValidationError = 'empty' | 'tooLong'

/** Options controlling how incoming Host module snapshots merge into local editor state. */
export interface MergePromptModulesOptions {
  /** Replace this module's draft with the incoming Host state and clear its conflict. */
  readonly forceResetKey?: string
  /** Update this module's baseline revision to the incoming Host state while keeping its local draft. */
  readonly adoptRevKeepDraftKey?: string
}

/** Map a CHN chain key to its localized label key. */
export function chainLabelKey(chain: PromptChainKey): ModelsSettingsLocaleKey {
  switch (chain) {
    case 'writing.screenplay': return 'promptsChainScreenplay'
    case 'style.bind': return 'promptsChainStyle'
    case 'assets.extract': return 'promptsChainAssetsExtract'
    case 'writing.storyboard': return 'promptsChainStoryboard'
    case 'production.storyboard_to_video': return 'promptsChainShotsCompile'
    case 'production.review': return 'promptsChainReview'
    case 'production.watch': return 'promptsChainWatch'
  }
}

/** Map a prompt locale to its localized label key. */
export function localeLabelKey(locale: PromptLocale): ModelsSettingsLocaleKey {
  switch (locale) {
    case 'zh-Hans': return 'promptsLocaleZhHans'
    case 'en': return 'promptsLocaleEn'
  }
}

/** Return true when the local draft differs from the last loaded Host state. */
export function isDraftDirty(server: SelectedPromptModule, draft: PromptModuleDraft): boolean {
  return draft.content !== server.content || draft.isEnabled !== server.isEnabled
}

/**
 * Validate editable prompt module fields before calling Host `save`.
 * @param draft - Local draft values.
 * @returns Validation error kind or `null` when valid.
 */
export function validatePromptModuleDraft(draft: PromptModuleDraft): PromptModuleDraftValidationError | null {
  const trimmed = draft.content.trim()
  if (trimmed.length === 0) return 'empty'
  if (trimmed.length > PROMPT_MODULE_MAX_CONTENT_LENGTH) return 'tooLong'
  return null
}

/** Map a draft validation failure kind to its localized error copy key. */
export function draftValidationErrorKey(error: PromptModuleDraftValidationError): ModelsSettingsLocaleKey {
  return error === 'empty' ? 'promptsErrorEmptyContent' : 'promptsErrorContentTooLong'
}

/** Extract a structured `HUA_PROMPT_PACK_*` error code from an unknown thrown value. */
export function extractPromptPackErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const withCode = error as { code?: unknown; message?: unknown }
  if (typeof withCode.code === 'string' && withCode.code.startsWith('HUA_PROMPT_PACK_')) {
    return withCode.code
  }
  if (typeof withCode.message === 'string') {
    const match = /HUA_PROMPT_PACK_[A-Z_]+/.exec(withCode.message)
    if (match) return match[0]
  }
  return undefined
}

/** Return true when the thrown error represents an optimistic revision conflict. */
export function isRevisionConflictError(error: unknown): boolean {
  return extractPromptPackErrorCode(error) === 'HUA_PROMPT_PACK_REV_CONFLICT'
}

/** Map a Host prompt-pack error to a localized copy key. */
export function mapPromptPackErrorKey(error: unknown): ModelsSettingsLocaleKey {
  switch (extractPromptPackErrorCode(error)) {
    case 'HUA_PROMPT_PACK_REV_CONFLICT': return 'promptsErrorRevConflict'
    case 'HUA_PROMPT_PACK_INVALID_INPUT': return 'promptsErrorInvalidInput'
    case 'HUA_PROMPT_PACK_FORBIDDEN': return 'promptsErrorForbidden'
    case 'HUA_PROMPT_PACK_MODULE_NOT_FOUND': return 'promptsErrorModuleNotFound'
    case 'HUA_PROMPT_PACK_STORAGE_FAILED': return 'promptsErrorStorageFailed'
    default: return 'promptsErrorGeneric'
  }
}

/** Create clean editor items from a fresh Host module snapshot. */
export function createPromptModuleEditorItems(modules: readonly SelectedPromptModule[]): readonly PromptModuleEditorItem[] {
  return modules.map(server => ({
    server,
    draft: { content: server.content, isEnabled: server.isEnabled },
    conflict: null,
    errorKey: null,
    saving: false,
    resetting: false,
  }))
}

function revisionRank(rev: number | null): number {
  return rev ?? 0
}

/** Return true when `candidate` is strictly older than `baseline`. */
export function isOlderRevision(candidate: number | null, baseline: number | null): boolean {
  return revisionRank(candidate) < revisionRank(baseline)
}

/** 新选择中的模块修订号可能低于旧包的修订号。 */
export function isOlderModule(candidate: SelectedPromptModule, baseline: SelectedPromptModule): boolean {
  if (candidate.activeRev !== baseline.activeRev) return candidate.activeRev < baseline.activeRev
  return isOlderRevision(candidate.rev, baseline.rev)
}

function serverStateChanged(previous: SelectedPromptModule, next: SelectedPromptModule): boolean {
  return previous.packageId !== next.packageId
    || previous.activeRev !== next.activeRev
    || previous.rev !== next.rev
    || previous.source !== next.source
    || previous.content !== next.content
    || previous.isEnabled !== next.isEnabled
}

/**
 * 首次保存内置包时，Host 复制其他模块并保留各自修订号。订阅可能先于保存回执到达。
 * @param entry 同页的其他模块及草稿。
 * @param original 保存请求使用的模块版本。
 * @param saved 本次保存返回的模块。
 * @returns 原选择下未被其他写入修改的模块随副本更新，其余保留原有状态。
 */
export function followSavedCopy(
  entry: PromptModuleEditorItem,
  original: SelectedPromptModule,
  saved: SelectedPromptModule,
): PromptModuleEditorItem {
  const { server, conflict } = entry
  if (saved.packageId === original.packageId
    || server.packageId !== original.packageId
    || server.activeRev !== original.activeRev
    || conflict?.missing) return entry

  const copy = { ...server, packageId: saved.packageId, activeRev: saved.activeRev }
  const latest = conflict?.latestServer
  if (latest && serverStateChanged(copy, latest)) return entry
  return { ...entry, server: latest ?? copy, conflict: null }
}

/**
 * Merge an incoming Host module list into the current editor state without losing unsaved drafts.
 *
 * Clean items adopt the incoming Host state directly. Dirty items keep their local draft; if the
 * Host state changed underneath them, a conflict notice is attached unless the caller explicitly
 * requested resetting the draft or adopting the new revision while keeping the draft.
 *
 * @param current - Current editor items.
 * @param incoming - Ordered module states returned by Host `list` or `watch`.
 * @param options - Optional per-module conflict resolution directive.
 * @returns Updated ordered editor items.
 */
export function mergeServerPromptModules(
  current: readonly PromptModuleEditorItem[],
  incoming: readonly SelectedPromptModule[],
  options: MergePromptModulesOptions = {},
): readonly PromptModuleEditorItem[] {
  const byKey = new Map(current.map(item => [item.server.key, item]))
  const merged = incoming.map((nextServer): PromptModuleEditorItem => {
    const existing = byKey.get(nextServer.key)
    byKey.delete(nextServer.key)
    if (!existing) {
      return {
        server: nextServer,
        draft: { content: nextServer.content, isEnabled: nextServer.isEnabled },
        conflict: null,
        errorKey: null,
        saving: false,
        resetting: false,
      }
    }
    const knownLatest = existing.conflict?.latestServer ?? existing.server
    const isStale = isOlderModule(nextServer, knownLatest)
    const freshestServer = isStale ? knownLatest : nextServer
    if (options.forceResetKey === nextServer.key) {
      return {
        ...existing,
        server: freshestServer,
        draft: { content: freshestServer.content, isEnabled: freshestServer.isEnabled },
        conflict: null,
        errorKey: null,
      }
    }
    if (options.adoptRevKeepDraftKey === nextServer.key && existing.server.packageId === freshestServer.packageId) {
      return {
        ...existing,
        server: freshestServer,
        conflict: null,
        errorKey: null,
      }
    }
    if (isStale) {
      return existing
    }
    const dirty = isDraftDirty(existing.server, existing.draft)
    if (!dirty && !existing.conflict) {
      return {
        ...existing,
        server: nextServer,
        draft: { content: nextServer.content, isEnabled: nextServer.isEnabled },
        conflict: null,
      }
    }
    if (existing.conflict?.missing || serverStateChanged(existing.server, nextServer)) {
      return {
        ...existing,
        conflict: { latestServer: nextServer },
      }
    }
    return existing
  })
  for (const item of byKey.values()) {
    if (options.forceResetKey !== item.server.key && (item.conflict || isDraftDirty(item.server, item.draft))) {
      merged.push({ ...item, conflict: { missing: true } })
    }
  }
  return merged
}

/** Format a module revision badge using localized prefix/fallback strings. */
export function formatRevisionText(
  rev: number | null,
  revPrefix: string,
  revNone: string,
): string {
  return rev === null ? revNone : `${revPrefix} ${rev}`
}
