import { describe, expect, test } from 'bun:test'

import { documentSelectionText, spliceDocumentSelection } from './document-splice'

const content = 'Scene one.\nScene two.\nScene three.'

describe('spliceDocumentSelection', () => {
  test('replaces only the selected range', () => {
    const selection = { end: 21, start: 11, version: 3 }
    expect(documentSelectionText(content, selection)).toBe('Scene two.')
    const result = spliceDocumentSelection({
      currentContent: content,
      currentVersion: 3,
      replacement: 'Scene two, at night.',
      selection,
    })
    expect(result).toEqual({
      content: 'Scene one.\nScene two, at night.\nScene three.',
      outcome: 'replaced',
    })
  })

  test('refuses a selection taken from an older version', () => {
    expect(spliceDocumentSelection({
      currentContent: content,
      currentVersion: 4,
      replacement: 'anything',
      selection: { end: 21, start: 11, version: 3 },
    })).toEqual({ outcome: 'stale_selection' })
  })

  test('refuses a range the document no longer covers', () => {
    expect(spliceDocumentSelection({
      currentContent: content,
      currentVersion: 1,
      replacement: 'anything',
      selection: { end: 9_000, start: 11, version: 1 },
    })).toEqual({ outcome: 'out_of_range' })
  })

  test('keeps surrounding text byte-for-byte, including the tail', () => {
    const result = spliceDocumentSelection({
      currentContent: content,
      currentVersion: 1,
      replacement: 'X',
      selection: { end: 10, start: 0, version: 1 },
    })
    expect(result.outcome).toBe('replaced')
    expect(result.outcome === 'replaced' && result.content).toBe('X\nScene two.\nScene three.')
  })
})
