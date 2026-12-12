import { expect, test } from 'bun:test'
import { rebaseSelection } from './selection-rebase'

test('follow the selected passage across repeated replacements and preserve surrounding content', () => {
  const before = '开场\n人物犹豫。\n尾声', after = '开场\n人物停下脚步，犹豫。\n尾声'
  const next = rebaseSelection(before, after, { start: 3, end: 8 })
  expect(after.slice(next.start, next.end)).toBe('人物停下脚步，犹豫。')
  const final = '开场\n人物决定了。\n尾声'
  const last = rebaseSelection(after, final, next)
  expect(final.slice(last.start, last.end)).toBe('人物决定了。')
  expect(rebaseSelection('abc def ghi', 'Xabc def ghi', { start: 4, end: 7 })).toEqual({ start: 5, end: 8 })
  expect(rebaseSelection('abc def ghi', 'abc def ghiX', { start: 4, end: 7 })).toEqual({ start: 4, end: 7 })
})
