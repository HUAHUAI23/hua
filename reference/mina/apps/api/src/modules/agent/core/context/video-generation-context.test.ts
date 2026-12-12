import { expect, test } from 'bun:test'

import { videoGenerationContextText } from './video-generation-context'

test('a model without a tuned note of its own is described by the range it offers', () => {
  const text = videoGenerationContextText({ model: 'custom-video', providerName: 'relay', defaultDurationSeconds: 5 }, 'zh-Hans', { min: 5, max: 10 })
  expect(text).toContain('当前模型每条视频 5–10 秒；每个生成单元的时长须在此范围内。')
  expect(videoGenerationContextText({ model: 'custom-video', providerName: 'relay' }, 'en', { min: 5, max: 10 })).toContain('Each video supports 5–10 seconds')
  // Without a range nothing is claimed.
  expect(videoGenerationContextText({ model: 'custom-video', providerName: 'relay' }, 'en')).not.toContain('supports')
})

test('a Seedance model keeps its own note and is not described twice', () => {
  const text = videoGenerationContextText({ model: 'doubao-seedance-2-0', providerName: 'volcengine' }, 'en', { min: 4, max: 15 })
  expect(text.match(/Each video supports/g)).toHaveLength(1)
  expect(text).toContain('4–15 seconds')
})
