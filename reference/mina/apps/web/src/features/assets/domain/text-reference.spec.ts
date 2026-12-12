import { expect, test } from 'bun:test'
import { insertTextReference } from './text-reference'

test('text references append without joining words and preserve multiline content', () => {
  expect(insertTextReference('Scene prompt', 'Soft light\nFine grain')).toEqual({
    value: 'Scene prompt\nSoft light\nFine grain', cursor: 34, inserted: { start: 13, end: 34 },
  })
  expect(insertTextReference('', 'Style')).toEqual({ value: 'Style', cursor: 5, inserted: { start: 0, end: 5 } })
})

test('inserting at the current selection replaces only selected text', () => {
  expect(insertTextReference('Before old after', 'new', { start: 7, end: 10 })).toEqual({ value: 'Before new after', cursor: 10, inserted: { start: 7, end: 10 } })
  // The added line breaks are not part of what was inserted.
  const between = insertTextReference('AB', 'Style', { start: 1, end: 1 })
  expect(between).toEqual({ value: 'A\nStyle\nB', cursor: 8, inserted: { start: 2, end: 7 } })
  expect(between.value.slice(between.inserted.start, between.inserted.end)).toBe('Style')
})
