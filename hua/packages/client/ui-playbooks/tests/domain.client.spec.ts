import { brandString } from '@deepseek-ai/dsh-brand'
import type { DocumentId } from '@hua/documents/types'
import { newCanvasId } from '@hua/ids'
import type { MethodId, MethodSummary, ScriptId, ScriptSummary } from '@hua/playbooks/types'
import { describe, expect, it } from 'vitest'
import {
  buildInitialEpisodes,
  buildMethodPickerItems,
  computeBookCompletedStages,
  extractPlaybookErrorCode,
  filterMethods,
  filterScripts,
  isSamePlaybookScope,
  isSourceDocumentEligible,
  mapPlaybookErrorKey,
  removeEpisodeAt,
  resizeEpisodeList,
  resolveCanvasPlaybookScope,
  validateCreateScriptForm,
} from '../src/client/domain.ts'

const canvasA = newCanvasId()
const canvasB = newCanvasId()
const scopeA = resolveCanvasPlaybookScope(canvasA)
const scopeB = resolveCanvasPlaybookScope(canvasB)

function makeMethod(id: string, name: string, stageCount = 2): MethodSummary {
  return {
    id: brandString<MethodId>(id),
    scope: scopeA,
    name,
    stageCount,
    updatedAt: 1_700_000_000_000,
  }
}

function makeScript(id: string, title: string, completed = 0, total = 4): ScriptSummary {
  return {
    id: brandString<ScriptId>(id),
    scope: scopeA,
    title,
    methodId: brandString<MethodId>('m-1'),
    revision: 1,
    progress: { completed, total },
    updatedAt: 1_700_000_000_000,
  }
}

describe('ui-playbooks domain helpers', () => {
  it('compares canvas scopes accurately', () => {
    expect(isSamePlaybookScope(scopeA, resolveCanvasPlaybookScope(canvasA))).toBe(true)
    expect(isSamePlaybookScope(scopeA, scopeB)).toBe(false)
    expect(isSamePlaybookScope(scopeA, undefined)).toBe(false)
  })

  it('filters scripts and methods case-insensitively', () => {
    const scripts = [makeScript('s1', 'Rainy Night'), makeScript('s2', 'Dawn Express')]
    expect(filterScripts(scripts, '  rainy ').map(item => item.id)).toEqual(['s1'])
    expect(filterScripts(scripts, '').length).toBe(2)

    const methods = [makeMethod('m1', 'Short Episodic'), makeMethod('m2', 'Feature Film')]
    expect(filterMethods(methods, 'feature').map(item => item.id)).toEqual(['m2'])
  })

  it('pins selected method when search is empty and deduplicates by id', () => {
    const m1 = makeMethod('m1', 'Method One')
    const m2 = makeMethod('m2', 'Method Two')
    const pinned = makeMethod('m3', 'Pinned Method')

    expect(buildMethodPickerItems([m1, m2], pinned, '').map(item => item.id)).toEqual(['m3', 'm1', 'm2'])
    expect(buildMethodPickerItems([m1, m2], m2, '').map(item => item.id)).toEqual(['m1', 'm2'])
    expect(buildMethodPickerItems([m1, m2], pinned, 'Two').map(item => item.id)).toEqual(['m2'])
  })

  it('maps step progress onto 0..4 book cover stages', () => {
    expect(computeBookCompletedStages({ completed: 0, total: 0 })).toBe(0)
    expect(computeBookCompletedStages({ completed: 0, total: 8 })).toBe(0)
    expect(computeBookCompletedStages({ completed: 1, total: 8 })).toBe(1)
    expect(computeBookCompletedStages({ completed: 4, total: 8 })).toBe(2)
    expect(computeBookCompletedStages({ completed: 7, total: 8 })).toBe(3)
    expect(computeBookCompletedStages({ completed: 8, total: 8 })).toBe(4)
  })

  it('allows only text and script documents with version >= 1 as sources', () => {
    expect(isSourceDocumentEligible({ kind: 'text', currentVersion: 1 })).toBe(true)
    expect(isSourceDocumentEligible({ kind: 'script', currentVersion: 3 })).toBe(true)
    expect(isSourceDocumentEligible({ kind: 'storyboard', currentVersion: 2 })).toBe(false)
    expect(isSourceDocumentEligible({ kind: 'text', currentVersion: 0 })).toBe(false)
  })

  it('builds, resizes, and removes contiguous episode directories', () => {
    const initial = buildInitialEpisodes(2, ep => `Ep ${ep}`)
    expect(initial).toEqual([
      { episode: 1, title: 'Ep 1' },
      { episode: 2, title: 'Ep 2' },
    ])

    const edited = [{ episode: 1, title: 'Opening' }, { episode: 2, title: 'Twist' }]
    const expanded = resizeEpisodeList(edited, 3, ep => `Ep ${ep}`)
    expect(expanded).toEqual([
      { episode: 1, title: 'Opening' },
      { episode: 2, title: 'Twist' },
      { episode: 3, title: 'Ep 3' },
    ])

    const removed = removeEpisodeAt(expanded, 0)
    expect(removed).toEqual([
      { episode: 1, title: 'Twist' },
      { episode: 2, title: 'Ep 3' },
    ])

    const single = [{ episode: 1, title: 'Only One' }]
    expect(removeEpisodeAt(single, 0)).toEqual(single)
  })

  it('validates create script drafts against PLY creation rules', () => {
    const methodId = brandString<MethodId>('m-1')
    const source = { documentId: brandString<DocumentId>('doc-1'), version: 2 }
    const episodes = [{ episode: 1, title: '  Pilot  ' }]

    expect(validateCreateScriptForm({ title: '   ', methodId, source, episodes })).toEqual({
      ok: false,
      errorKey: 'validationTitleRequired',
    })
    expect(validateCreateScriptForm({ title: 'Rain', methodId: undefined, source, episodes })).toEqual({
      ok: false,
      errorKey: 'validationMethodRequired',
    })
    expect(validateCreateScriptForm({ title: 'Rain', methodId, source: undefined, episodes })).toEqual({
      ok: false,
      errorKey: 'validationSourceRequired',
    })
    expect(validateCreateScriptForm({ title: 'Rain', methodId, source, episodes: [{ episode: 1, title: ' ' }] })).toEqual({
      ok: false,
      errorKey: 'validationEpisodesRequired',
    })

    expect(validateCreateScriptForm({ title: '  Rain  ', methodId, source, episodes })).toEqual({
      ok: true,
      title: 'Rain',
      methodId,
      source,
      episodes: [{ episode: 1, title: 'Pilot' }],
    })
  })

  it('extracts and maps known HUA_PLY error codes safely', () => {
    const coded = Object.assign(new Error('raw internal path /tmp/x'), { code: 'HUA_PLY_BUSY' })
    expect(extractPlaybookErrorCode(coded)).toBe('HUA_PLY_BUSY')
    expect(mapPlaybookErrorKey(coded)).toBe('errorBusy')
    expect(mapPlaybookErrorKey(new Error('HUA_PLY_REVISION_CONFLICT happened'))).toBe('errorRevisionConflict')
    expect(mapPlaybookErrorKey(new Error('unexpected'))).toBe('errorUnknown')
  })
})
