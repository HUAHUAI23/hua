/** 移植 mina document-reversal.test 的局部撤销、重叠和重做用例。 */
import { expect, it } from 'vitest'
import { draftChanges, reverseDraft } from '../src/revisions.ts'

const before = 'Opening\nold first\nBridge\nold second\nEnding\n'
const after = before.replaceAll('old', 'new')
const input = { before, after, direction: 'undo' as const, current: after + 'Author epilogue\n' }

it('撤销一处保留另一处及后续手改，重复撤销、重做不重复追加', () => {
  const one = { ...input, changes: [1] }
  const current = input.current.replace('new first', 'old first')
  expect(reverseDraft(one)).toEqual({ content: current, conflicts: [], unresolved: false })
  expect(reverseDraft({ ...one, current })?.content).toBe(current)
  expect(reverseDraft({ ...one, current, direction: 'redo' })?.content).toBe(input.current)
  expect(reverseDraft(input)?.content).toBe(before + 'Author epilogue\n')
})

it('两处重叠分别处理，未全部选择时只可预览', () => {
  const edit = { ...input, current: input.current.replaceAll('new', 'author') }
  expect(reverseDraft({ ...edit, choices: ['current'] })?.unresolved).toBe(true)
  expect(reverseDraft({ ...edit, choices: ['proposed', 'current'] })).toMatchObject({
    content: edit.current.replace('author first', 'old first'), unresolved: false,
  })
  expect(reverseDraft({ ...input, choices: ['current'] })).toBeUndefined()
  expect(reverseDraft({ ...input, changes: [3] })).toBeUndefined()
  expect(reverseDraft({ ...input, changes: [] })).toBeUndefined()
  expect(draftChanges('a'.repeat(1_000_001), '')).toBeUndefined()
})

it.each([
  ['a\nb\n', 'a\ninserted\nb\n'], ['a\nremoved\nb\n', 'a\nb\n'], ['same\nsame\nsame\n', 'same\nnew\nsame\n'],
  ['海上🌙。', '海上🌊。'], ['窗外雨。', '窗外雪。'],
])('恢复插入、删除、重复段落或同一行中的改动 %s', (old, next) => {
  expect(reverseDraft({ ...input, before: old, after: next, current: next })?.content).toBe(old)
})
it('保留同一行末尾新增的手写内容', () => {
  expect(reverseDraft({ before: '雨停了。', after: '雪停了。', current: '雪停了。天亮了。', direction: 'undo' })?.content).toBe('雨停了。天亮了。')
})
