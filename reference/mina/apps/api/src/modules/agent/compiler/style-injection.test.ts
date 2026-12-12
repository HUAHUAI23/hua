import { expect, test } from 'bun:test'
import { applyStyleToPrompt } from './style-injection'

test('style injection preserves creative text and authored negative instructions', () => {
  const body = '教室坐满学生，玻璃碎裂，黑板写着“倒计时”。\n\nAvoid: 人物，文字，水印'
  const style = { prompt: '写实', negativePrompt: '破损，群像，文字，水印' }
  const report = { adjustments: [], blockedRefs: [], issues: [] }
  expect(applyStyleToPrompt(body, undefined, report, 'video')).toBe(body)
  expect(applyStyleToPrompt(body, style, report, 'video')).toBe(`${body}\n\nStyle: 写实\n\nAvoid: ${style.negativePrompt}`)
})
