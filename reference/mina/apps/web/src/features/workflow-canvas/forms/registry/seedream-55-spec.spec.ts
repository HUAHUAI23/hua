import { expect, test } from 'bun:test'
import { VolcengineSeedream55ParamsSchema } from '@mina/contracts/modules/tasks/image-model-params'
import { paramsForSpec } from './client-model-registry'
import { imageClientModelSpecs } from './image-specs'
import { seedream55ClientModelSpec } from './seedream-55-spec'

test('Seedream 5.5 normalizes mode-specific defaults', () => {
  const defaults = VolcengineSeedream55ParamsSchema.parse({})
  expect(defaults.size).toBe('2K')
  expect(defaults.background).toBe('auto')
  expect(defaults.outputFormat).toBe('png')
  expect(defaults.maxImages).toBe(30)
  const layers = seedream55ClientModelSpec.normalizeParams?.({ layerDecomposition: true, size: '2K', background: 'opaque', outputFormat: 'jpeg', textRecognition: true })!
  expect(layers.layerDecomposition).toBe(true)
  expect(layers.size).toBe('auto')
  expect(layers.background).toBe('auto')
  expect(layers.outputFormat).toBe('jpeg')
  expect(layers.maxImages).toBe(30)
  const ordinary = seedream55ClientModelSpec.normalizeParams?.({ layerDecomposition: false, size: 'auto', textRecognition: true })!
  expect(ordinary.size).toBe('2K')
  expect(ordinary.textRecognition).toBe(false)
})

test('switching away from Seedream 5.5 normalizes model-specific size and image limits', () => {
  const pro = imageClientModelSpecs.find((spec) => spec.key.model === 'doubao-seedream-5-0-pro-260628')!
  const previous = {
    ...VolcengineSeedream55ParamsSchema.parse({ layerDecomposition: true, size: 'auto', textRecognition: true, maxImages: 100 }),
  }

  const proParams = paramsForSpec(previous, pro)
  expect(proParams.size).toBe('auto')
  expect(proParams.background).toBe('opaque')
  expect(proParams.layerDecomposition).toBe(true)
})
