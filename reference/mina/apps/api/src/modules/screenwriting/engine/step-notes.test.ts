import { expect, test } from 'bun:test'

import { priorNotesFor } from './step-notes'

test('an episode reads only the requests sent while it was in the batch', () => {
  const notes = [
    { text: '整体保持轻喜剧' },
    { text: '第一批节奏放慢', cursorFrom: 1, cursorTo: 5 },
    { text: '第六集加一场雨戏', cursorFrom: 6, cursorTo: 10 },
  ]
  expect(priorNotesFor(notes, 7)).toEqual(['整体保持轻喜剧', '第六集加一场雨戏'])
  expect(priorNotesFor(notes)).toEqual(['整体保持轻喜剧', '第一批节奏放慢', '第六集加一场雨戏'])
})

test('every earlier request is read whole, however long the history', () => {
  const notes = ['保留结尾', 'a'.repeat(4000), 'b'.repeat(4000), 'c'.repeat(4000)].map(text => ({ text }))
  expect(priorNotesFor(notes)).toEqual(['保留结尾', 'a'.repeat(4000), 'b'.repeat(4000), 'c'.repeat(4000)])
})

test('blank requests are not history', () => {
  expect(priorNotesFor([{ text: '  ' }, { text: '保留结尾' }])).toEqual(['保留结尾'])
})
