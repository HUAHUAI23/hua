import { expect, it } from 'vitest'
import { parseShotEnvelope, parseShotText } from '../src/index.ts'
import { loadCompilerFixtureDataset } from './fixtures/loader.ts'

it('separates the production prompt from first-frame instructions in every reference fixture', () => {
  for (const { shots } of loadCompilerFixtureDataset('references.fixtures.json').cases) {
    for (const { input } of shots) {
      const result = parseShotEnvelope(input.rawEnvelope)
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.code)
      expect(result.value.duration).toEqual(input.sourceDuration)
      expect(result.value.keyframe).toEqual(input.keyframe)
      expect(result.value.body).not.toContain('---')
    }
  }
})

it('reads a fenced envelope with loose settings, ignoring surrounding prose and relay marks', () => {
  const draft = '备注\r\n\u200b时长：5.5秒\r\n画幅：9：16 竖屏\r\n模式：i2v\r\n---\r\n👩‍🎨 @char_lin'
  const reply = '完成。\n```text\n' + draft + '\n```\n附注 @char_extra'
  expect(parseShotEnvelope(reply, { requirePlan: true })).toEqual({
    ok: true,
    value: { duration: { kind: 'seconds', seconds: 6 }, aspect: '9:16', plan: 'reference_images', body: '👩‍🎨 @char_lin' },
  })
  expect(parseShotText('\ufeff\u200b#shot 1\n---\nA').shots).toEqual([{ index: 1, body: 'A' }])
})

it('combines still sections and treats a header alone as a reason only', () => {
  const draft = 'keyframe: 起幅\n---\n@keyframe 推近。\n--- keyframe ---\n'
  expect(parseShotEnvelope(draft)).toEqual({ ok: true, value: { body: '@keyframe 推近。' } })
  expect(parseShotEnvelope(draft + 'A\n--- keyframe ---\nB')).toEqual({
    ok: true, value: { body: '@keyframe 推近。', keyframe: { reason: '起幅', prompt: 'A\nB' } },
  })
})

it('accepts bare prompts and reports missing content or a required plan', () => {
  expect(parseShotEnvelope('duration: soon\naspect: wide\nplan: t2v\nBody')).toEqual({
    ok: true, value: { body: 'Body', plan: 'text_to_video' },
  })
  expect(parseShotEnvelope('---\n--- keyframe ---\nStill')).toEqual({
    ok: true, value: { body: '', keyframe: { prompt: 'Still' } },
  })
  expect(parseShotEnvelope('plan: other\n---\nBody', { requirePlan: true })).toEqual({ ok: false, code: 'missing_plan' })
  expect(parseShotEnvelope('duration: 5s')).toEqual({ ok: false, code: 'missing_body' })
})
