import { describe, expect, test } from 'bun:test'

import {
  SaveScriptDocumentSchema,
  ScriptDocumentContentSchema,
  ScriptSelectionAssistantSchema,
} from '../src/modules/screenwriting/document.schemas'

describe('screenwriting document contracts', () => {
  test('accepts one million character documents and rejects larger ones', () => {
    expect(ScriptDocumentContentSchema.parse('x'.repeat(1_000_000))).toHaveLength(1_000_000)
    expect(() => ScriptDocumentContentSchema.parse('x'.repeat(1_000_001))).toThrow()
  })

  test('marks AI-authored passage saves as selection edits', () => {
    expect(SaveScriptDocumentSchema.parse({
      content: 'next',
      expectedVersion: 2,
      changeKind: 'selection',
    }).changeKind).toBe('selection')
  })

  test('accepts a versioned selection assistant turn', () => {
    expect(ScriptSelectionAssistantSchema.parse({
      conversationId: 'selection_1',
      expectedDocumentVersion: 3,
      history: [{ role: 'assistant', text: '可以更克制一些。' }],
      instruction: '把这句改得更克制',
      sectionContent: '她猛地推开门。',
      sectionId: 'sec_scene',
      selection: { start: 0, end: 7 },
      target: { kind: 'document' },
    }).selection).toEqual({ start: 0, end: 7 })
  })

  test('rejects a selection beyond the current section', () => {
    expect(() => ScriptSelectionAssistantSchema.parse({
      conversationId: 'selection_1',
      expectedDocumentVersion: 3,
      instruction: '改写',
      sectionContent: '短句',
      sectionId: 'sec_scene',
      selection: { start: 0, end: 3 },
      target: { kind: 'document' },
    })).toThrow()
  })
})
