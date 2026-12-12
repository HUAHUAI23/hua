import { describe, expect, test } from 'bun:test'
import { INTEGRATED_MEDIA_MODELS } from '@mina/contracts/modules/tasks/model-display-names'

import { TaskModelCatalogService } from './model-catalog.service'
import { ModelRegistry } from './model-registry'
import { registerTaskModels } from './register-models'

describe('integrated media model list', () => {
  const specs = registerTaskModels(new ModelRegistry()).list().filter((spec) => spec.key.provider !== 'dev')

  test('names every registered model exactly once, under its own provider and capability', () => {
    const listed = INTEGRATED_MEDIA_MODELS.map((item) => `${item.capability}:${item.provider}:${item.model}`)
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed.sort()).toEqual(specs.map((spec) =>
      `${spec.key.kind === 'image_generation' ? 'image' : 'video'}:${spec.key.provider}:${spec.key.model}`).sort())
  })

  test('the catalog shows the same short names the canvas and settings pickers use', async () => {
    const registry = new ModelRegistry()
    for (const spec of specs) registry.register(spec)
    const descriptors = await new TaskModelCatalogService(registry, { listAvailableModelKeys: async () => new Set() }).listDescriptors()
    const names = new Map(INTEGRATED_MEDIA_MODELS.map((item) => [item.model, item.displayName]))
    for (const descriptor of descriptors) expect(descriptor.displayName).toBe(names.get(descriptor.model)!)
  })
})
