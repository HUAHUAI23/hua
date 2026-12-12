import { expect, test } from 'bun:test'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { reverseDocumentChange } from './document-reversal'

const before = 'Opening\nold first\nBridge\nold second\nEnding\n'
const after = 'Opening\nnew first\nBridge\nnew second\nEnding\n'
const diff = computeDocumentDiff({ before, after, fromVersion: 1, toVersion: 2 })
const input = { before, after, fromVersion: 1, toVersion: 2, direction: 'undo' as const, resolutions: {} }

test('reversing one edit preserves other AI edits and later unrelated manual text', () => {
  const current = `New introduction\n${after}Author epilogue\n`
  const result = reverseDocumentChange({ ...input, current, hunkIds: [diff.hunks[0]!.id] })
  expect(result.unresolved).toBe(false)
  expect(result.content).toBe(current.replace('new first', 'old first'))
})

test('overlapping edits require explicit resolution while unrelated edits survive either choice', () => {
  const current = after.replace('new first', 'author first') + 'Author epilogue\n'
  const preview = reverseDocumentChange({ ...input, current, hunkIds: [diff.hunks[0]!.id] })
  expect(preview.unresolved).toBe(true)
  const id = preview.conflicts[0]!.id
  expect(reverseDocumentChange({ ...input, current, hunkIds: [diff.hunks[0]!.id], resolutions: { [id]: 'current' } }).content).toBe(current)
  expect(reverseDocumentChange({ ...input, current, hunkIds: [diff.hunks[0]!.id], resolutions: { [id]: 'reversal' } }).content).toBe(current.replace('author first', 'old first'))
})

test('whole-revision reversal and redo preserve later text and do not duplicate changes', () => {
  const current = after + 'Author epilogue\n'
  const undone = reverseDocumentChange({ ...input, current })
  expect(undone.content).toBe(before + 'Author epilogue\n')
  expect(reverseDocumentChange({ ...input, current: undone.content }).content).toBe(undone.content)
  expect(reverseDocumentChange({ ...input, current: undone.content, direction: 'redo' }).content).toBe(current)
})

test('insertion, deletion, repeated text and invalid hunk references', () => {
  for (const [before, after] of [['a\nb\n', 'a\ninserted\nb\n'], ['a\nremoved\nb\n', 'a\nb\n'], ['same\nsame\nsame\n', 'same\nnew\nsame\n']]) {
    expect(reverseDocumentChange({ ...input, before: before!, after: after!, current: after! }).content).toBe(before!)
  }
  expect(() => reverseDocumentChange({ ...input, current: after, hunkIds: ['wrong'] })).toThrow('SCRIPT_CHANGE_HUNK_INVALID')
})


test('batch undo of changes 1, 3 and 6 preserves unselected edits and later writing', () => {
  const before = Array.from({ length: 6 }, (_, i) => `Scene ${i + 1}\nold ${i + 1}\nunchanged ${i + 1}\n`).join('')
  const after = before.replaceAll('old', 'new')
  const diff = computeDocumentDiff({ before, after, fromVersion: 1, toVersion: 2 })
  expect(diff.hunks).toHaveLength(6)
  const current = after + 'Later author addition\n'
  const result = reverseDocumentChange({ ...input, before, after, current, hunkIds: [0, 2, 5].map(index => diff.hunks[index]!.id) })
  expect(result.unresolved).toBe(false)
  expect(result.content).toBe(current.replace('new 1', 'old 1').replace('new 3', 'old 3').replace('new 6', 'old 6'))
})
