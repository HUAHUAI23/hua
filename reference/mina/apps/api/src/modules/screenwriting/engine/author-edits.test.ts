import { expect, test } from 'bun:test'
import { authorEditedPassages } from './author-edits'

test('lists the passages the author changed since the AI last wrote the draft', () => {
  const ai = '第六集\n沈辞入府。\n她低声问：你是谁？\n结尾'
  const current = '第六集\n沈辞入府。\n她低声问：你到底是什么人？\n结尾\n新增：雨夜伏笔。'
  expect(authorEditedPassages([{ after: ai, changeKind: 'ai' }, { after: current, changeKind: 'manual' }], current))
    .toEqual(['她低声问：你到底是什么人？', '新增：雨夜伏笔。'])
})

test('a draft the author has not touched since the AI wrote it has no author edits', () => {
  const text = '第六集\n正文'
  expect(authorEditedPassages([{ after: text, changeKind: 'ai' }], text)).toEqual([])
  expect(authorEditedPassages([{ after: 'x', changeKind: 'manual' }, { after: text, changeKind: 'ai' }], text)).toEqual([])
  expect(authorEditedPassages(undefined, text)).toEqual([])
})
