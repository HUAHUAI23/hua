/** 单批视觉回复解析与时间轴约束单元测试。 */
import { expect, it } from 'vitest'
import { parseVisionBatchReply } from '../src/parse-reply.ts'
import { sample } from './vision-fixture.ts'

const batch0 = sample.frames.slice(0, 3)
const batch1 = sample.frames.slice(2)

const validCut = (timeMs: number) => ({
  timeMs, framing: '中景', camera: '推近', action: '人物转头', transition: '切',
  refs: [], videoPrompt: `镜头 ${timeMs}`, limitations: [],
})

it('解析纯 JSON 与单个 json 代码围栏中的合法切点', () => {
  const payload = JSON.stringify({ cuts: [validCut(0), validCut(1000)] })
  expect(parseVisionBatchReply(payload, batch0, sample.range, 0)).toEqual({
    state: 'succeeded',
    cuts: [validCut(0), validCut(1000)],
  })
  const fenced = `  \`\`\`json\n${payload}\n\`\`\`  `
  expect(parseVisionBatchReply(fenced, batch0, sample.range, 0)).toEqual({
    state: 'succeeded',
    cuts: [validCut(0), validCut(1000)],
  })
})

it('拒绝非 JSON、额外字段、空提示词、虚构时间点和乱序切点', () => {
  const badInputs = [
    '',
    '无法分析',
    JSON.stringify({ cuts: [validCut(0)], extra: true }),
    JSON.stringify({ cuts: [{ ...validCut(0), videoPrompt: '   ' }] }),
    JSON.stringify({ cuts: [validCut(0), validCut(500)] }),
    JSON.stringify({ cuts: [validCut(0), validCut(2000), validCut(1000)] }),
    JSON.stringify({ cuts: [validCut(0), validCut(0)] }),
  ]
  for (const raw of badInputs) {
    expect(parseVisionBatchReply(raw, batch0, sample.range, 0)).toEqual({ state: 'failed' })
  }
})

it('第一批必须从首帧开始，后续批允许无新切点延续前镜', () => {
  expect(parseVisionBatchReply(JSON.stringify({ cuts: [validCut(1000)] }), batch0, sample.range, 0))
    .toEqual({ state: 'failed' })
  expect(parseVisionBatchReply(JSON.stringify({ cuts: [] }), batch0, sample.range, 0))
    .toEqual({ state: 'failed' })
  expect(parseVisionBatchReply(JSON.stringify({ cuts: [] }), batch1, sample.range, 1))
    .toEqual({ state: 'succeeded', cuts: [] })
  // 跨批引用非本批采样点（1000 不在 batch1 中）必须拒绝
  expect(parseVisionBatchReply(JSON.stringify({ cuts: [validCut(1000)] }), batch1, sample.range, 1))
    .toEqual({ state: 'failed' })
})
