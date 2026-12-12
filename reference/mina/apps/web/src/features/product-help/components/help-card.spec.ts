import { describe, expect, test } from 'bun:test'

import { withoutMarks } from './HelpCard'

describe('streamed answer text', () => {
  test('marks and a mark still arriving are not shown', () => {
    expect(withoutMarks('去设置 [[source:s1]] 页面 [[go:account.billing]]。')).toBe('去设置  页面 。')
    expect(withoutMarks('看这里 [[sou')).toBe('看这里 ')
    expect(withoutMarks('数组 a[1] 不受影响')).toBe('数组 a[1] 不受影响')
  })
})
