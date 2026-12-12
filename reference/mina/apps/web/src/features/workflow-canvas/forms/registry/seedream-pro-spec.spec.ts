import { expect, test } from 'bun:test'
import { VolcengineSeedreamProParamsSchema } from '@mina/contracts/modules/tasks/image-model-params'
import { baseMessages } from '../../../../lib/i18n-messages'
import { createNodeTaskValidators } from '../validation'
import { paramsForSpec, resolveClientModel } from './client-model-registry'
import { seedreamProClientModelSpec } from './seedream-pro-spec'
import './index'

test('switching from Lite removes unsupported features and restores valid Pro defaults', () => {
  const spec = seedreamProClientModelSpec
  expect(resolveClientModel(spec.key)).toBe(spec)
  const params = paramsForSpec({ count: 4, size: '4K', webSearch: true, maxImages: 4, sequentialImageGeneration: 'auto', optimizePrompt: true }, spec)
  expect(params.count).toBe(1)
  expect(params.size).toBe('2K')
  expect(params.layerDecomposition).toBe(false)
  expect('webSearch' in params).toBe(false)
  expect('sequentialImageGeneration' in params).toBe(false)
  expect(VolcengineSeedreamProParamsSchema.safeParse(params).success).toBe(true)
  expect(spec.mediaCapabilities.inputImages?.max).toBe(10)
})

test('automatic layers allow an empty prompt while normal Pro and existing models require it', () => {
  const validators = createNodeTaskValidators(baseMessages)
  const value = { ...seedreamProClientModelSpec.key, prompt: '', params: { layerDecomposition: true, size: 'auto' } }
  expect(validators.onSubmit({ value })).toBeUndefined()
  expect(validators.onSubmit({ value: { ...value, params: {} } })?.fields.prompt).toBeDefined()
  expect(validators.onChange({ value: { ...value, params: { layerDecomposition: true, size: '2048x2048' } } })?.fields.params).toBeDefined()
  expect(validators.onChange({ value: { ...value, prompt: 'Edit', params: { background: 'transparent', outputFormat: 'jpeg' } } })?.fields.params).toBeDefined()
})
