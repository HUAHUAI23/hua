import { expect, test } from 'bun:test'

import { computeTextLineDiff, computeTextWordDiff } from '../src/modules/diff/text-diff'

test('共享文本 Diff 同时提供行级与中文词级计算', () => {
  const lines = computeTextLineDiff('第一行\n第二行', '第一行\n新第二行')
  const words = computeTextWordDiff('皇后来打工', '皇后来认真打工', { locale: 'zh-CN' })

  expect(lines?.some((change) => change.removed && change.value.includes('第二行'))).toBe(true)
  expect(lines?.some((change) => change.added && change.value.includes('新第二行'))).toBe(true)
  expect(words?.some((change) => change.added && change.value.includes('认真'))).toBe(true)
})

test('共享文本 Diff 在输入超过预算时停止计算', () => {
  expect(computeTextWordDiff('123', '456', { maxInputChars: 5 })).toBeUndefined()
  expect(computeTextLineDiff('123', '456', { maxInputChars: 5 })).toBeUndefined()
})
