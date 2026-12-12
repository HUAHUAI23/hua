import { describe, expect, test } from 'bun:test'

import { frameSelectionPatch } from '@mina/contracts/modules/tasks/frame-options'

import type { AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import { GoogleGeminiImageSpec } from './google/gemini.spec'
import { VolcengineSeedream55Spec } from './volcengine/seedream-55.spec'
import { VolcengineSeedreamProSpec } from './volcengine/seedream-pro.spec'
import { VolcengineSeedanceSpec } from './volcengine/seedance.spec'
import { ModelRegistry } from './model-registry'
import { TaskModelCatalogService, type ModelAvailabilitySource } from './model-catalog.service'

const availabilitySource = (keys: string[] = []): ModelAvailabilitySource => ({
  listAvailableModelKeys: async () => new Set(keys),
})

describe('TaskModelCatalogService', () => {
  test('exposes model-specific generation defaults fields', async () => {
    const registry = new ModelRegistry()
    registry.register(new GoogleGeminiImageSpec('gemini-3-pro-image-preview'))
    registry.register(new VolcengineSeedreamProSpec())
    registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-260128'))
    registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-fast-260128'))
    const descriptors = await new TaskModelCatalogService(registry, availabilitySource()).listDescriptors()

    const image = descriptors.find((model) => model.model === 'gemini-3-pro-image-preview')
    const imageSize = image?.fields.find((field) => field.key === 'imageSize')
    const imageAspectRatio = image?.fields.find((field) => field.key === 'aspectRatio')
    expect(imageSize?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K'])
    expect(imageAspectRatio?.options?.map((option) => option.value)).not.toContain('1:8')

    const seedream = descriptors.find((model) => model.model === 'doubao-seedream-5-0-pro-260628')
    const seedreamCount = seedream?.fields.find((field) => field.key === 'count')
    const seedreamSize = seedream?.fields.find((field) => field.key === 'size')
    const seedreamAspectRatio = seedream?.fields.find((field) => field.key === 'aspectRatio')
    expect(seedreamCount?.max).toBe(1)
    expect(seedreamSize?.options?.map((option) => option.value)).toContain('2816x1584')
    expect(seedreamSize?.options?.map((option) => option.value)).toContain('1584x2816')
    expect(seedreamSize?.options?.map((option) => option.value)).toContain('2K')
    expect(seedreamSize?.options?.find((option) => option.value === '2816x1584')?.label).toBe('2K · 16:9 · 2816x1584')
    expect(seedreamAspectRatio).toBeUndefined()

    const video = descriptors.find((model) => model.model === 'doubao-seedance-2-0-260128')
    const ratio = video?.fields.find((field) => field.key === 'ratio')
    const resolution = video?.fields.find((field) => field.key === 'resolution')
    const generateAudio = video?.fields.find((field) => field.key === 'generateAudio')
    const returnLastFrame = video?.fields.find((field) => field.key === 'returnLastFrame')
    expect(ratio?.options?.map((option) => option.value)).toContain('adaptive')
    expect(resolution?.options?.map((option) => option.value)).toEqual(['480p', '720p', '1080p'])
    expect(generateAudio?.kind).toBe('boolean')
    expect(generateAudio?.defaultValue).toBe(true)
    expect(video?.defaults.generateAudio).toBe(true)
    expect(returnLastFrame?.kind).toBe('boolean')

    const fastVideo = descriptors.find((model) => model.model === 'doubao-seedance-2-0-fast-260128')
    const fastResolution = fastVideo?.fields.find((field) => field.key === 'resolution')
    expect(fastResolution?.options?.map((option) => option.value)).toEqual(['480p', '720p'])
  })

  test('publishes the frame grid each model picks its output with', async () => {
    const registry = new ModelRegistry()
    registry.register(new GoogleGeminiImageSpec('gemini-3-pro-image-preview'))
    registry.register(new VolcengineSeedream55Spec())
    registry.register(new VolcengineSeedreamProSpec())
    registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-fast-260128'))
    const descriptors = await new TaskModelCatalogService(registry, availabilitySource()).listDescriptors()
    const frameOf = (model: string) => descriptors.find((descriptor) => descriptor.model === model)?.frame

    // Both Seedream generations fold the ratio into `size`, from their own table.
    const lite = frameOf('doubao-seedream-5-5-261028')
    const pro = frameOf('doubao-seedream-5-0-pro-260628')
    expect(lite?.resolutionKey).toBe('size')
    expect(lite?.ratioKey).toBeUndefined()
    expect(lite?.resolutions.map((option) => option.value)).toEqual(['1K', '1.5K', '2K'])
    expect(pro?.resolutions.map((option) => option.value)).toEqual(['1K', '1.5K', '2K'])
    expect(frameSelectionPatch(lite!, { ratio: '4:3', resolution: '2K' })).toEqual({ size: '2368x1776' })
    expect(frameSelectionPatch(pro!, { ratio: '4:3', resolution: '2K' })).toEqual({ size: '2368x1776' })

    // Split models name the parameter each axis lives in.
    const gemini = frameOf('gemini-3-pro-image-preview')
    expect(gemini).toMatchObject({ ratioKey: 'aspectRatio', resolutionKey: 'imageSize' })
    expect(gemini?.ratios.map((option) => option.value)).not.toContain('1:8')

    // A model's own limits narrow its grid, the same way they narrow its fields.
    expect(frameOf('doubao-seedance-2-0-fast-260128')).toMatchObject({ ratioKey: 'ratio', resolutionKey: 'resolution' })
    expect(frameOf('doubao-seedance-2-0-fast-260128')?.resolutions.map((option) => option.value))
      .toEqual(['480p', '720p'])
  })

  test('marks a model available only when an active price exists for it', async () => {
    const registry = new ModelRegistry()
    registry.register(new GoogleGeminiImageSpec('gemini-3-pro-image-preview'))
    registry.register(new VolcengineSeedreamProSpec())
    const descriptors = await new TaskModelCatalogService(
      registry,
      availabilitySource(['image_generation:google:gemini-3-pro-image-preview']),
    ).listDescriptors()

    const priced = descriptors.find((model) => model.model === 'gemini-3-pro-image-preview')
    const unpriced = descriptors.find((model) => model.model === 'doubao-seedream-5-0-pro-260628')
    expect(priced?.available).toBe(true)
    expect(unpriced?.available).toBe(false)
  })

  test('offers every model some connection of the account pool serves, without requiring a platform price', async () => {
    const registry = new ModelRegistry()
    registry.register(new GoogleGeminiImageSpec('gemini-3-pro-image-preview'))
    registry.register(new GoogleGeminiImageSpec('gemini-3.1-flash-image-preview'))
    registry.register(new VolcengineSeedreamProSpec())
    registry.register(new VolcengineSeedream55Spec())
    const resolver = {
      async describe() {
        return {
          image: {
            capability: 'image' as const,
            source: 'user' as const,
            billingMode: 'byok' as const,
            // A relay key limited to one Seedream model, and a Google key for one Gemini model.
            members: [
              { credentialId: 'credential_1', provider: 'volcengine' as const, allowedModels: ['doubao-seedream-5-0-pro-260628'] },
              { credentialId: 'credential_2', provider: 'google' as const, allowedModels: ['gemini-3-pro-image-preview'] },
            ],
            usable: true,
          },
          video: { capability: 'video' as const, source: 'system' as const, billingMode: 'platform_credit' as const, members: [], usable: true },
          llm: { capability: 'llm' as const, source: 'system' as const, billingMode: 'platform_credit' as const, members: [], usable: true },
        }
      },
    } as unknown as AiCredentialResolver
    const descriptors = await new TaskModelCatalogService(
      registry,
      availabilitySource(),
      resolver,
      { isConfigured: () => false },
    ).listDescriptors('account_1')
    const available = (model: string) => descriptors.find((descriptor) => descriptor.model === model)?.available

    expect(available('doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(available('gemini-3-pro-image-preview')).toBe(true)
    expect(available('doubao-seedream-5-5-261028')).toBe(false)
    expect(available('gemini-3.1-flash-image-preview')).toBe(false)
    expect(descriptors.every((descriptor) => descriptor.billingMode === 'byok')).toBe(true)
  })

  test('offers only the models a relay connection\'s upstream has, though the connection allows every model', async () => {
    const registry = new ModelRegistry()
    registry.register(new VolcengineSeedreamProSpec())
    registry.register(new VolcengineSeedream55Spec())
    registry.register(new VolcengineSeedanceSpec('doubao-seedance-2-0-260128'))
    registry.register(new VolcengineSeedanceSpec('doubao-seedance-1-5-pro-251215'))
    // 蘑菇云 connections save an empty allow-list; the relay itself has no Seedream 5.5 or Seedance 1.5 Pro.
    const pool = (capability: 'image' | 'video') => ({
      capability, source: 'user' as const, billingMode: 'byok' as const, usable: true,
      members: [{ credentialId: `credential_${capability}`, provider: 'volcengine' as const, upstream: 'mogu' as const, allowedModels: [] }],
    })
    const resolver = {
      async describe() {
        return {
          image: pool('image'),
          video: pool('video'),
          llm: { capability: 'llm' as const, source: 'system' as const, billingMode: 'platform_credit' as const, members: [], usable: true },
        }
      },
    } as unknown as AiCredentialResolver
    const descriptors = await new TaskModelCatalogService(registry, availabilitySource(), resolver).listDescriptors('account_1')
    const available = (model: string) => descriptors.find((descriptor) => descriptor.model === model)?.available

    expect(available('doubao-seedream-5-0-pro-260628')).toBe(true)
    expect(available('doubao-seedance-2-0-260128')).toBe(true)
    expect(available('doubao-seedream-5-5-261028')).toBe(false)
    expect(available('doubao-seedance-1-5-pro-251215')).toBe(false)
  })
})
