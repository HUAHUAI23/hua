import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeDocuments, DocumentError } from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import {
  buildDocumentConflict,
  computeLineDiff,
  en,
  extractDocumentErrorCode,
  freeMarkdownToPlate,
  isDocumentVersionConflict,
  mapDocumentErrorKey,
  plateToScriptMarkdown,
  scriptMarkdownToPlate,
  zh,
} from '../src/client/index.ts'

describe('Plate markdown AST round-trip', () => {
  it('round-trips protocol script documents with sections, records, metadata, and inline markers', () => {
    const source = [
      '## Opening [sec_open]',
      '',
      '#char 1 [ch_lin]',
      'name: Lin Xia',
      '---',
      'Enters the rainy alley <!-- phase: ignite --> with a **lantern**.',
      '',
      '- First beat',
      '- Second beat',
    ].join('\n')

    const plateValue = scriptMarkdownToPlate(source)
    expect(plateValue.some(node => node.type === 'script-section')).toBe(true)
    expect(plateValue.some(node => node.type === 'script-record')).toBe(true)
    expect(plateToScriptMarkdown(plateValue)).toBe(source)
  })

  it('round-trips free text markdown without interpreting protocol syntax', () => {
    const source = [
      '# Plain Notes',
      '',
      '> Keep this quote intact',
      '',
      '1. Shot one',
      '2. Shot two',
    ].join('\n')

    const plateValue = freeMarkdownToPlate(source)
    expect(plateValue.some(node => node.type === 'script-section')).toBe(false)
    expect(plateToScriptMarkdown(plateValue)).toBe(source)
  })
})

describe('conflict comparison helpers and error mapping', () => {
  it('computes line diffs between remote and local document versions', () => {
    const diff = computeLineDiff(
      'Line A\nRemote line B\nLine C',
      'Line A\nLocal line B\nLine C\nLocal line D',
    )
    expect(diff).toEqual([
      { kind: 'same', text: 'Line A' },
      { kind: 'remote', text: 'Remote line B' },
      { kind: 'local', text: 'Local line B' },
      { kind: 'same', text: 'Line C' },
      { kind: 'local', text: 'Local line D' },
    ])
  })

  it('builds structured conflict state from a newer remote document snapshot', () => {
    const docs = createFakeDocuments()
    const scope = { kind: 'canvas' as const, id: newCanvasId() }
    const created = docs.create(scope, { kind: 'script', title: 'Pilot', content: 'v1 text', author: 'person' })
    docs.save(created.id, 'v2 agent text', { expectedVersion: 1, author: 'agent' })
    const latest = docs.read(created.id)

    const conflict = buildDocumentConflict(1, 'v1 local edit', latest)
    expect(conflict.expectedVersion).toBe(1)
    expect(conflict.remoteVersion).toBe(2)
    expect(conflict.remoteAuthor).toBe('agent')
    expect(conflict.localContent).toBe('v1 local edit')
    expect(conflict.remoteContent).toBe('v2 agent text')
  })

  it('extracts HUA_DOC_* error codes and identifies version conflicts', () => {
    const conflictErr = new DocumentError('HUA_DOC_VERSION_CONFLICT', 3)
    expect(extractDocumentErrorCode(conflictErr)).toBe('HUA_DOC_VERSION_CONFLICT')
    expect(isDocumentVersionConflict(conflictErr)).toBe(true)
    expect(mapDocumentErrorKey(conflictErr)).toBe('errorConflict')

    const remoteMessageErr = new Error('Remote call failed: HUA_DOC_VERSION_CONFLICT')
    expect(isDocumentVersionConflict(remoteMessageErr)).toBe(true)
    expect(mapDocumentErrorKey(new Error('HUA_DOC_NOT_FOUND'))).toBe('errorNotFound')
    expect(mapDocumentErrorKey(new Error('unexpected failure'))).toBe('errorGeneric')
  })
})

describe('i18n parity and ADR-0008 token compliance', () => {
  it('keeps en and zh locale dictionaries aligned with non-empty strings', () => {
    const enKeys = Object.keys(en).sort()
    const zhKeys = Object.keys(zh).sort()
    expect(zhKeys).toEqual(enKeys)
    for (const key of enKeys) {
      expect(en[key as keyof typeof en].trim().length).toBeGreaterThan(0)
      expect(zh[key as keyof typeof zh].trim().length).toBeGreaterThan(0)
    }
  })

  it('uses only --dsw-alias-* tokens with zero color literals in documents.module.css', () => {
    const cssPath = resolve(import.meta.dirname, '../src/client/documents.module.css')
    const css = readFileSync(cssPath, 'utf8')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\s*\(/i)
    expect(css).not.toMatch(/\bhsla?\s*\(/i)
  })
})
