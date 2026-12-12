import { expect, test } from 'bun:test'
import { listAllClientModels, paramsForSpec } from './client-model-registry'
import './index'

test('all image models exposing a watermark control default it off', () => {
  const models = listAllClientModels('image_generation').filter((spec) => spec.key.provider === 'volcengine')
  expect(models).toHaveLength(2)
  for (const spec of models) {
    expect(paramsForSpec({}, spec).watermark).toBe(false)
    expect(paramsForSpec({ watermark: true }, spec).watermark).toBe(true)
  }
})

test('video models exposing audio controls default them on and preserve an explicit off choice', () => {
  const models = listAllClientModels('video_generation').filter((spec) => spec.key.provider === 'volcengine')
  expect(models.length).toBe(6)
  for (const spec of models) {
    expect(paramsForSpec({}, spec).generateAudio).toBe(true)
    expect(paramsForSpec({ generateAudio: false }, spec).generateAudio).toBe(false)
  }
})
