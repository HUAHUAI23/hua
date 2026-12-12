import { expect, test } from 'bun:test'
import { outputExcerpt } from './output-document'

test('document excerpts flatten model Markdown without changing ordinary punctuation', () => {
  expect(outputExcerpt('## 《等海》\n\n**林晚**在等父亲。\n- [车票](https://example.test)与 `old_ticket`\n> *海是蓝的*')).toBe('《等海》 林晚在等父亲。 车票与 old_ticket 海是蓝的')
})

test('document excerpts remain bounded and preserve short plain prose', () => {
  expect(outputExcerpt('第一章：雨。')).toBe('第一章：雨。')
  expect(outputExcerpt('长'.repeat(300))).toHaveLength(160)
  expect(outputExcerpt('长'.repeat(300)).endsWith('…')).toBe(true)
})
