import { describe,expect,test } from 'bun:test'

import { parseScriptDocument,spliceScriptSection } from '../../../../../..//packages/editor/src/script-protocol'

import {
documentPanelLayoutClassNames,
replaceTextSelection,
resolveActiveSectionId,
resolveDocumentEditTarget,
resolveSelectionPopoverSide,
} from './DocumentPanel'
import { applyMarkdownEdit } from './SimpleMarkdownEditor'

declare const Bun: { file(path: URL): { text(): Promise<string> } }

describe('simple Markdown editor transformations', () => {
  test('wraps and unwraps an inline selection', () => {
    const wrapped = applyMarkdownEdit('hello world', 6, 11, 'bold')
    expect(wrapped).toEqual({ selectionEnd: 13, selectionStart: 8, value: 'hello **world**' })
    expect(applyMarkdownEdit(wrapped.value, wrapped.selectionStart, wrapped.selectionEnd, 'bold'))
      .toEqual({ selectionEnd: 11, selectionStart: 6, value: 'hello world' })
  })

  test('inserts paired markers at an empty cursor', () => {
    expect(applyMarkdownEdit('hello', 5, 5, 'italic'))
      .toEqual({ selectionEnd: 6, selectionStart: 6, value: 'hello**' })
  })

  test('adds and removes line prefixes across a selection', () => {
    const listed = applyMarkdownEdit('one\ntwo\nthree', 1, 7, 'bullet')
    expect(listed.value).toBe('- one\n- two\nthree')
    expect(applyMarkdownEdit(listed.value, listed.selectionStart, listed.selectionEnd, 'bullet').value)
      .toBe('one\ntwo\nthree')
  })

  test('numbers selected lines in order', () => {
    expect(applyMarkdownEdit('one\ntwo', 0, 7, 'ordered').value).toBe('1. one\n2. two')
    expect(applyMarkdownEdit('one\n\ntwo', 0, 8, 'ordered').value).toBe('1. one\n\n2. two')
  })
})

describe('document edit target', () => {
  test('edits an applied but unfinalized document directly while its stage is open', () => {
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: true,
      documentVersion: 2,
      proposalStatus: 'applied',
    })).toBe('document')
  })

  test('keeps a pending proposal as the checkpoint draft target', () => {
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: true,
      documentVersion: 2,
      proposalStatus: 'pending',
    })).toBe('proposal')
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: false,
      documentVersion: 2,
      proposalStatus: 'pending',
    })).toBe('none')
  })

  test('adopted versions permit new drafts while active operations protect editing', () => {
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: true,
      documentVersion: 2,
      finalizedVersion: 2,
    })).toBe('document')
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: false,
      documentVersion: 2,
    })).toBe('none')
    expect(resolveDocumentEditTarget({
      allowDocumentEdit: true,
      documentVersion: 2,
      proposalStatus: 'rejected',
    })).toBe('none')
  })
})

describe('document section tabs', () => {
  test('retains a valid tab and falls back after the document shape changes', () => {
    expect(resolveActiveSectionId('sec_middle', ['sec_start', 'sec_middle'])).toBe('sec_middle')
    expect(resolveActiveSectionId('sec_removed', ['sec_start', 'sec_middle'])).toBe('sec_start')
    expect(resolveActiveSectionId(undefined, [])).toBe('')
  })

  test('keeps many section tabs inside the document width', () => {
    expect(documentPanelLayoutClassNames.body).toContain('min-w-0')
    expect(documentPanelLayoutClassNames.tabs).toContain('min-w-0')
    expect(documentPanelLayoutClassNames.sectionViewport).toContain('overflow-x-auto')
    expect(documentPanelLayoutClassNames.sectionList).toContain('min-w-max')
    expect(documentPanelLayoutClassNames.footer).toContain('min-w-0')
  })
})

describe('document selection assistant', () => {
  test('replaces only the selected passage and returns its next range', () => {
    expect(replaceTextSelection('before old after', { start: 7, end: 10 }, 'new line')).toEqual({
      selection: { start: 7, end: 15 },
      text: 'before new line after',
    })
    expect(replaceTextSelection('short', { start: 2, end: 9 }, 'no')).toBeUndefined()
  })

  test('places the conversation beside the selection when space permits', () => {
    expect(resolveSelectionPopoverSide({
      desiredWidth: 400,
      left: 900,
      top: 300,
      viewportHeight: 800,
      viewportWidth: 1200,
    })).toBe('left')
    expect(resolveSelectionPopoverSide({
      desiredWidth: 500,
      left: 300,
      top: 700,
      viewportHeight: 800,
      viewportWidth: 700,
    })).toBe('top')
  })
})

describe('section editing keeps what was typed', () => {
  test('the section round-trip trims the space and the newline just typed, which is why the editor never round-trips a keystroke through it', () => {
    const document = '# 大纲\n\n## 第一段 [sec_aaa]\n\n第一行\n'
    const readBack = (content: string) =>
      parseScriptDocument(content).sections.find((section) => section.id === 'sec_aaa')?.body.trim()
    expect(readBack(spliceScriptSection(document, 'sec_aaa', '第一行 ') ?? '')).toBe('第一行')
    expect(readBack(spliceScriptSection(document, 'sec_aaa', '第一行\n') ?? '')).toBe('第一行')
    expect(readBack(spliceScriptSection(document, 'sec_aaa', '第一行\n\n第二段') ?? '')).toBe('第一行\n\n第二段')
  })
})

// Caret, selection assistant and autosave regressions are exercised in the production browser harness.
