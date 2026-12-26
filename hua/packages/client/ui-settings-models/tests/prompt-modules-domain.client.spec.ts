import type { SelectedPromptModule } from '@hua/prompt-packs/types'
import { describe, expect, it } from 'vitest'
import {
  PROMPT_CHAIN_KEYS,
  PROMPT_LOCALES,
  PROMPT_MODULE_MAX_CONTENT_LENGTH,
  PROMPT_PROTOCOL_LAYERS,
  chainLabelKey,
  createPromptModuleEditorItems,
  draftValidationErrorKey,
  extractPromptPackErrorCode,
  followSavedCopy,
  formatRevisionText,
  isDraftDirty,
  isOlderRevision,
  isRevisionConflictError,
  localeLabelKey,
  mapPromptPackErrorKey,
  mergeServerPromptModules,
  validatePromptModuleDraft,
} from '../src/client/prompt-modules-domain.ts'

const baseModule: SelectedPromptModule = {
  key: 'role', packageId: 'A', activeRev: 1,
  name: 'Screenwriter role',
  content: 'Write a concise screenplay.',
  isEnabled: true,
  digest: 'digest-1',
  source: 'default',
  rev: null,
}

const overriddenModule: SelectedPromptModule = {
  ...baseModule,
  content: 'Write a dramatic screenplay.',
  source: 'override',
  rev: 2,
}

describe('prompt-modules-domain', () => {
  it('covers all seven chains, two locales, and marks protocol layers read-only', () => {
    expect(PROMPT_CHAIN_KEYS).toHaveLength(7)
    expect(PROMPT_LOCALES).toEqual(['zh-Hans', 'en'])
    for (const chain of PROMPT_CHAIN_KEYS) {
      expect(chainLabelKey(chain)).toMatch(/^promptsChain/)
    }
    for (const locale of PROMPT_LOCALES) {
      expect(localeLabelKey(locale)).toMatch(/^promptsLocale/)
    }
    expect(PROMPT_PROTOCOL_LAYERS).toHaveLength(2)
    expect(PROMPT_PROTOCOL_LAYERS.every(layer => !layer.editable)).toBe(true)
  })

  it('validates empty and oversized drafts matching Host limits', () => {
    expect(validatePromptModuleDraft({ content: '   \n\t  ', isEnabled: true })).toBe('empty')
    expect(draftValidationErrorKey('empty')).toBe('promptsErrorEmptyContent')
    expect(validatePromptModuleDraft({
      content: 'a'.repeat(PROMPT_MODULE_MAX_CONTENT_LENGTH + 1),
      isEnabled: true,
    })).toBe('tooLong')
    expect(draftValidationErrorKey('tooLong')).toBe('promptsErrorContentTooLong')
    expect(validatePromptModuleDraft({
      content: `  ${'a'.repeat(PROMPT_MODULE_MAX_CONTENT_LENGTH)}  `,
      isEnabled: false,
    })).toBeNull()
  })

  it('detects dirty state and formats revision labels', () => {
    expect(isDraftDirty(baseModule, { content: baseModule.content, isEnabled: true })).toBe(false)
    expect(isDraftDirty(baseModule, { content: 'Changed', isEnabled: true })).toBe(true)
    expect(isDraftDirty(baseModule, { content: baseModule.content, isEnabled: false })).toBe(true)
    expect(formatRevisionText(null, 'Rev', 'Built-in')).toBe('Built-in')
    expect(formatRevisionText(3, 'Rev', 'Built-in')).toBe('Rev 3')
  })

  it('extracts and maps structured prompt-pack error codes', () => {
    const conflictErr = Object.assign(new Error('conflict'), { code: 'HUA_PROMPT_PACK_REV_CONFLICT' })
    expect(extractPromptPackErrorCode(conflictErr)).toBe('HUA_PROMPT_PACK_REV_CONFLICT')
    expect(isRevisionConflictError(conflictErr)).toBe(true)
    expect(mapPromptPackErrorKey(conflictErr)).toBe('promptsErrorRevConflict')

    const messageOnlyErr = new Error('Remote failed: HUA_PROMPT_PACK_FORBIDDEN')
    expect(extractPromptPackErrorCode(messageOnlyErr)).toBe('HUA_PROMPT_PACK_FORBIDDEN')
    expect(mapPromptPackErrorKey(messageOnlyErr)).toBe('promptsErrorForbidden')
    expect(mapPromptPackErrorKey(new Error('network down'))).toBe('promptsErrorGeneric')
  })

  it('首次保存的回执不会覆盖其他模块的新正文、缺失或再次切包冲突', () => {
    const builtin = { ...baseModule, packageId: 'builtin' }
    const original = { ...builtin, key: 'pacing' }
    const saved = { ...original, packageId: 'personal', activeRev: 2, rev: 1 }
    const copy = { ...builtin, packageId: saved.packageId, activeRev: saved.activeRev }
    const [entry] = createPromptModuleEditorItems([builtin])
    const dirty = { ...entry!, draft: { content: '草稿', isEnabled: false } }
    for (const snapshot of [
      [],
      [{ ...copy, content: '外部修改', rev: 1 }],
      [{ ...copy, isEnabled: false }],
      [{ ...copy, activeRev: 4 }],
      [{ ...copy, packageId: 'other', activeRev: 3 }],
    ]) {
      const [conflicted] = mergeServerPromptModules([dirty], snapshot)
      expect(followSavedCopy(conflicted!, original, saved)).toBe(conflicted)
    }
  })

  it('跨包保留草稿，拒绝同步到另一个包，允许切回原包后显式同步', () => {
    const [initial] = createPromptModuleEditorItems([overriddenModule])
    const draft = { content: 'A 草稿', isEnabled: true }
    const dirty = [{ ...initial!, draft }]
    const other = { ...overriddenModule, packageId: 'B', activeRev: 2 }
    const sync = { adoptRevKeepDraftKey: 'role' }
    const conflict = mergeServerPromptModules(dirty, [other], sync)
    expect(conflict[0]).toMatchObject({ server: overriddenModule, draft, conflict: { latestServer: other } })
    const empty = mergeServerPromptModules(conflict, [])
    expect(empty[0]).toMatchObject({ server: overriddenModule, draft, conflict: { missing: true } })
    expect(mergeServerPromptModules(empty, [], { forceResetKey: 'role' })).toEqual([])
    const back = { ...overriddenModule, activeRev: 4 }
    expect(mergeServerPromptModules(empty, [back], sync)[0]).toMatchObject({ server: back, draft, conflict: null })
    const latest = { ...other, rev: null }
    const clean = mergeServerPromptModules([initial!], [latest])
    expect(clean[0]?.server).toEqual(latest)
    expect(mergeServerPromptModules(clean, [overriddenModule])).toEqual(clean)
  })

  it('merges incoming snapshots while preserving dirty drafts and flagging conflicts', () => {
    const initial = createPromptModuleEditorItems([baseModule])
    // Clean item updates seamlessly
    const updatedClean = mergeServerPromptModules(initial, [overriddenModule])
    expect(updatedClean[0]?.server.rev).toBe(2)
    expect(updatedClean[0]?.draft.content).toBe(overriddenModule.content)
    expect(updatedClean[0]?.conflict).toBeNull()

    // Dirty item keeps draft and flags conflict when server changes underneath
    const dirtyItems = [{
      ...updatedClean[0]!,
      draft: { content: 'My unsaved local draft', isEnabled: false },
    }]
    const newerServer: SelectedPromptModule = { ...overriddenModule, content: 'Server v3', rev: 3 }
    const conflicted = mergeServerPromptModules(dirtyItems, [newerServer])
    expect(conflicted[0]?.draft).toEqual({ content: 'My unsaved local draft', isEnabled: false })
    expect(conflicted[0]?.server.rev).toBe(2)
    expect(conflicted[0]?.conflict?.latestServer?.rev).toBe(3)

    // Adopting revision keeps local draft and advances baseline rev
    const adopted = mergeServerPromptModules(conflicted, [newerServer], { adoptRevKeepDraftKey: 'role' })
    expect(adopted[0]?.draft).toEqual({ content: 'My unsaved local draft', isEnabled: false })
    expect(adopted[0]?.server.rev).toBe(3)
    expect(adopted[0]?.conflict).toBeNull()

    // Force-resetting replaces local draft with latest server state
    const reloaded = mergeServerPromptModules(conflicted, [newerServer], { forceResetKey: 'role' })
    expect(reloaded[0]?.draft).toEqual({ content: 'Server v3', isEnabled: true })
    expect(reloaded[0]?.server.rev).toBe(3)
    expect(reloaded[0]?.conflict).toBeNull()
  })

  it('prevents stale snapshots from regressing revisions or clobbering newer conflict metadata', () => {
    expect(isOlderRevision(null, 1)).toBe(true)
    expect(isOlderRevision(1, 2)).toBe(true)
    expect(isOlderRevision(2, 2)).toBe(false)
    expect(isOlderRevision(3, 2)).toBe(false)
    expect(isOlderRevision(null, null)).toBe(false)

    const rev2Items = createPromptModuleEditorItems([overriddenModule])
    // Clean item at rev 2 ignores stale rev 1 / null snapshot
    const afterStaleClean = mergeServerPromptModules(rev2Items, [baseModule])
    expect(afterStaleClean[0]?.server.rev).toBe(2)
    expect(afterStaleClean[0]?.draft.content).toBe(overriddenModule.content)
    expect(afterStaleClean[0]?.conflict).toBeNull()

    // Dirty item at rev 2 ignores stale snapshot without raising bogus conflict
    const dirtyRev2 = [{
      ...rev2Items[0]!,
      draft: { content: 'Local draft on rev 2', isEnabled: true },
    }]
    const afterStaleDirty = mergeServerPromptModules(dirtyRev2, [baseModule])
    expect(afterStaleDirty[0]?.server.rev).toBe(2)
    expect(afterStaleDirty[0]?.draft.content).toBe('Local draft on rev 2')
    expect(afterStaleDirty[0]?.conflict).toBeNull()

    // Conflicted item with known rev 3 does not regress conflict.latestServer when rev 2 arrives
    const rev3: SelectedPromptModule = { ...overriddenModule, content: 'Server v3', rev: 3 }
    const conflicted = mergeServerPromptModules(dirtyRev2, [rev3])
    const afterOlderConflict = mergeServerPromptModules(conflicted, [overriddenModule])
    expect(afterOlderConflict[0]?.conflict?.latestServer?.rev).toBe(3)

    // Force-reset with stale snapshot still adopts freshest known rev 3
    const forceResetStale = mergeServerPromptModules(conflicted, [overriddenModule], { forceResetKey: 'role' })
    expect(forceResetStale[0]?.server.rev).toBe(3)
    expect(forceResetStale[0]?.draft.content).toBe('Server v3')
  })
})
