import { expect, it } from 'vitest'
import { planVision } from '../src/vision-plan.ts'
import { input, reference, route, sample } from './vision-fixture.ts'

const selection = { reference, sample }

it('邻批共享一帧并分别计入图文和最大输出费用，单帧允许一张图的模型', () => {
  const { quote, batches } = planVision(input, selection, route)
  expect(batches.map(batch => batch.frames.map(frame => frame.timeMs))).toEqual([[0, 1000, 2000], [2000, 3000]])
  expect(quote.frameCount).toBe(5)
  const text = batches.reduce((sum, batch) => sum + Buffer.byteLength(batch.prompt), 0)
  expect(quote.cost).toEqual({ amount: (text + 2 * 20 + 5 * 100 + 2 * 200 * 2) / 1e6, currency: 'CNY' })
  expect(quote.summary).toContain('不发送原片或音轨')
  const single = { ...sample, frames: sample.frames.slice(0, 1) }
  expect(planVision(input, { reference, sample: single }, { ...route, maxFrames: 1 }).quote.frameCount).toBe(1)
})

it('指纹忽略侧重重复与排列，绑定原件、采样内容、时间、路由、价格、分批和完整指令', () => {
  const { fingerprint } = planVision(input, selection, route).quote
  expect(planVision({ ...input, focus: ['style', 'camera', 'camera'] }, selection, route).quote.fingerprint).toBe(fingerprint)
  for (const change of [{ instructions: input.instructions + ' ' }, { focus: [] }]) {
    expect(planVision({ ...input, ...change }, selection, route).quote.fingerprint).not.toBe(fingerprint)
  }
  for (const change of [{ maxFrames: 2 }, { maxOutputTokens: 201 }, { inputPerMillion: 3 },
    { model: { ...route.model, provider: 'other' } }]) {
    expect(planVision(input, selection, { ...route, ...change }).quote.fingerprint).not.toBe(fingerprint)
  }
  for (const change of [{ sha256: 'f'.repeat(64) }, { timeMs: 1 }]) {
    const frames = sample.frames.map((frame, i) => i === 0 ? { ...frame, ...change } : frame)
    expect(planVision(input, { reference, sample: { ...sample, frames } }, route).quote.fingerprint).not.toBe(fingerprint)
  }
  expect(planVision(input, { sample, reference: { ...reference, sha256: 'b'.repeat(64) } }, route).quote.fingerprint).not.toBe(fingerprint)
})

it('不支持图片、无法分批、上下文或价格不可用时拒绝报价', () => {
  for (const model of [undefined, { ...route, model: { ...route.model, inputModalities: ['text'] as const } },
    { ...route, maxFrames: 1 }, { ...route, maxOutputTokens: 4096 }, { ...route, tokensPerFrame: NaN }]) {
    expect(() => planVision(input, selection, model)).toThrow(expect.objectContaining({ code: 'HUA_REF_INPUT_LIMIT' }))
  }
  expect(() => planVision(input, selection, { ...route, inputPerMillion: Infinity }))
    .toThrow(expect.objectContaining({ code: 'HUA_REF_APPROVAL_REQUIRED' }))
})
