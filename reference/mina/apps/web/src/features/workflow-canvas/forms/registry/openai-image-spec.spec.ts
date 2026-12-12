import { expect, test } from 'bun:test'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OpenAiImageParamsSchema,
} from '@mina/contracts/modules/tasks/image-model-params'
import { baseMessages } from '../../../../lib/i18n-messages'
import { createNodeTaskValidators } from '../validation'
import { paramsForSpec, resolveClientModel } from './client-model-registry'
import { openAiImageClientModelSpecs } from './openai-image-spec'
import './index'

const pick = (params: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, params[key]]))

const flare = resolveClientModel({ kind: 'image_generation', provider: 'openai', model: OPENAI_GPT_IMAGE_2_5_FLARE_MODEL })!

test('registers GPT Image 2.5 models with valid defaults and sixteen input images', () => {
  expect(openAiImageClientModelSpecs.map((spec) => spec.displayName)).toEqual(['GPT Image 2.5 Sunburst', 'GPT Image 2.5 Flare'])
  for (const spec of openAiImageClientModelSpecs) {
    expect(resolveClientModel(spec.key)).toBe(spec)
    expect(OpenAiImageParamsSchema.safeParse(spec.defaults).success).toBe(true)
    expect(spec.mediaCapabilities.inputImages?.max).toBe(16)
  }
})

test('switching from Seedream keeps valid pixel sizes and drops what GPT Image cannot run', () => {
  const fromSeedream = paramsForSpec({ count: 15, size: '2048x2048', webSearch: true, outputFormat: 'jpeg', watermark: true }, flare)
  expect(pick(fromSeedream, ['count', 'size', 'outputFormat', 'quality'])).toEqual({ count: 4, size: '2048x2048', outputFormat: 'jpeg', quality: 'medium' })
  expect('webSearch' in fromSeedream).toBe(false)
  expect('watermark' in fromSeedream).toBe(false)
  expect(paramsForSpec({ size: '3K' }, flare).size).toBe('1024x1024')
  expect(OpenAiImageParamsSchema.safeParse(paramsForSpec({ size: '6240x2656', count: 2 }, flare)).success).toBe(true)
})

test('removed models are absent and 2.5 strips compression on model switches', () => {
  expect(resolveClientModel({ kind: 'image_generation', provider: 'openai', model: 'gpt-image-2' })).toBeUndefined()
  expect('outputCompression' in paramsForSpec({ outputFormat: 'png', outputCompression: 60 }, flare)).toBe(false)
})

test('form validation rejects combinations the Images API refuses', () => {
  const validators = createNodeTaskValidators(baseMessages)
  const value = { ...flare.key, prompt: 'A mug', params: { ...flare.defaults } }
  expect(validators.onSubmit({ value })).toBeUndefined()
  for (const params of [{ background: 'transparent', outputFormat: 'jpeg' }, { size: '1000x1000' }, { count: 5 }]) {
    expect(validators.onChange({ value: { ...value, params: { ...flare.defaults, ...params } } })?.fields.params).toBeDefined()
  }
})
