import { Context } from '@deepseek-ai/cordis'
import { ModelKeySchema } from '@hua/contracts'
import * as generation from '@hua/generation'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as catalogPlugin from '../src/index.ts'
import {
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_ARK_MODEL_SPECS,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  volcengineModelKey,
} from '@hua/generation-volcengine-ark'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { ModelCatalog, catalogEntryFromSpec, CatalogEntrySchema } from '../src/index.ts'

const entries = [openAIImageSpec, ...VOLCENGINE_ARK_MODEL_SPECS, ...GOOGLE_GENAI_MODEL_SPECS]
  .map(spec => CatalogEntrySchema.parse(catalogEntryFromSpec(spec)))

describe('ModelCatalog', () => {
  it('accepts plugin OpenAI, Google GenAI and Volcengine Ark entries with UI metadata', () => {
    const catalog = new ModelCatalog(entries)
    const imageKeys = catalog.list('image').map(entry => String(entry.key))
    const videoKeys = catalog.list('video').map(entry => String(entry.key))

    expect(imageKeys).toEqual([
      'image/google/gemini-3-pro-image-preview',
      'image/google/gemini-3.1-flash-image-preview',
      'image/google/imagen-4.0-generate-001',
      'image/openai/gpt-image-1',
      'image/volcengine/doubao-seedream-5-0-pro-260628',
      'image/volcengine/doubao-seedream-5-5-261028',
    ])
    expect(videoKeys).toEqual([
      'video/google/veo-3.1-fast-generate-preview',
      'video/google/veo-3.1-generate-preview',
      'video/volcengine/doubao-seedance-1-5-pro-251215',
      'video/volcengine/doubao-seedance-2-0-260128',
      'video/volcengine/doubao-seedance-2-0-fast-260128',
      'video/volcengine/doubao-seedance-2-0-mini-260615',
      'video/volcengine/doubao-seedance-2-5-260628',
      'video/volcengine/doubao-seedance-2-5-flash-261115',
    ])

    const seedreamPro = catalog.get(volcengineModelKey('image', VOLCENGINE_SEEDREAM_5_PRO_MODEL))
    expect(seedreamPro).toMatchObject({
      displayName: 'Seedream 5.0 Pro',
      apiFormats: [VOLCENGINE_ARK_FORMAT],
      capabilities: { outputKind: 'image', maxInputImages: 10, supportsReferenceImages: true, maxOutputs: 17 },
      pricing: { currency: 'CNY', billingMetric: 'image', tiers: ['size:1K', 'size:1.5K', 'size:2K', 'size:auto', 'size:custom'] },
    })
    expect(seedreamPro.ui?.defaults).toMatchObject({ size: '2K', count: 1 })
    expect(seedreamPro.ui?.fields.find(field => field.key === 'size')?.options?.map(option => option.value)).not.toContain('4K')

    const seedance25 = catalog.get(volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_5_MODEL))
    expect(seedance25).toMatchObject({
      displayName: 'Seedance 2.5',
      apiFormats: [VOLCENGINE_ARK_FORMAT],
      capabilities: {
        outputKind: 'video',
        maxInputImages: 30,
        maxReferenceImages: 30,
        maxReferenceVideos: 10,
        maxReferenceAudio: 10,
        supportsFirstFrame: true,
        supportsLastFrame: true,
        supportsReferenceImages: true,
        supportsLastFrameOutput: true,
      },
      pricing: { currency: 'CNY', billingMetric: 'duration_second', tiers: ['resolution:480p', 'resolution:720p', 'resolution:1080p'] },
    })
    expect(seedance25.ui?.defaults).toMatchObject({ durationSeconds: -1, ratio: 'adaptive', resolution: '720p' })
    expect(seedance25.ui?.fields.find(field => field.key === 'outputFormat')?.options?.map(option => option.value)).toEqual(['mp4', 'mov'])
  })

  it('rejects duplicate keys within and across merges', () => {
    const entry = entries[0]
    if (entry === undefined) throw new Error('built-in catalog is empty')
    const catalog = new ModelCatalog([entry])
    expect(() => { catalog.merge([entry]) }).toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_MODEL' }))
  })

  it('keeps a failed batch out of the catalog', () => {
    const existing = entries[0]
    if (existing === undefined) throw new Error('built-in catalog is empty')
    const existingKey = ModelKeySchema.parse(existing.key)
    const pending = { ...existing, key: ModelKeySchema.parse('image/openai/gpt-image-2'), displayName: 'GPT image 2' }
    const catalog = new ModelCatalog([existing])

    expect(() => { catalog.merge([pending, existing]) })
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_MODEL' }))
    expect(catalog.has(pending.key)).toBe(false)
    expect(catalog.get(existingKey)).toEqual(existing)

    expect(() => { catalog.merge([pending, { ...pending, version: -1 }]) }).toThrow()
    expect(catalog.has(pending.key)).toBe(false)
    expect(catalog.get(existingKey)).toEqual(existing)
  })

  it('returns defensive public views without executable fields', () => {
    const catalog = new ModelCatalog(entries)
    const view = catalog.publicView()
    const openAiKey = ModelKeySchema.parse('image/openai/gpt-image-1')
    const storedOpenAi = catalog.get(openAiKey)
    expect(view[0]?.apiFormats).not.toBe(storedOpenAi.apiFormats)
    expect(view[0]?.capabilities).not.toBe(storedOpenAi.capabilities)
    expect(view[0]?.pricing).not.toBe(storedOpenAi.pricing)
    expect(storedOpenAi).not.toHaveProperty('paramsSchema')

    const seedanceKey = volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_5_MODEL)
    const first = catalog.get(seedanceKey)
    const second = catalog.get(seedanceKey)
    expect(first.ui).not.toBe(second.ui)
    expect(first.ui?.defaults).not.toBe(second.ui?.defaults)
    expect(first.ui?.fields[0]?.options).not.toBe(second.ui?.fields[0]?.options)
    expect(first.ui?.frame?.resolutions).not.toBe(second.ui?.frame?.resolutions)
    expect(first.pricing.tiers).not.toBe(second.pricing.tiers)
    expect(first).not.toHaveProperty('paramsSchema')
    expect(first).not.toHaveProperty('prepareConfig')
  })

  it('registers built-in ModelSpecs into ctx.generation and disposes them cleanly', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    await ctx.plugin(generation)
    await ctx.plugin(catalogPlugin)
    expect(ctx.modelCatalog.list()).toEqual([])
    expect(ctx.generation.listModels()).toEqual([])
    const dispose = ctx.modelCatalog.merge(entries)
    const unregister = VOLCENGINE_ARK_MODEL_SPECS.map(spec => ctx.generation.models.register(spec))

    expect(ctx.modelCatalog.list()).toHaveLength(entries.length)
    expect(ctx.generation.listModels()).toHaveLength(VOLCENGINE_ARK_MODEL_SPECS.length)

    const seedanceKey = volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_5_MODEL)
    const validated = ctx.generation.validate({ model: seedanceKey, params: { prompt: '海边日落', durationSeconds: 10 } })
    expect(validated.mode).toBe('async')
    expect(ctx.generation.estimate(validated)).toEqual({ currency: 'CNY', amount: 5, metrics: { durationSeconds: 10 } })

    dispose()
    expect(ctx.modelCatalog.list()).toEqual([])
    for (const remove of unregister) remove()
    expect(ctx.generation.listModels()).toHaveLength(0)
    expect(ctx.generation.models.has(seedanceKey)).toBe(false)
  })

  it('boots standalone without ctx.generation', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })

    await ctx.plugin(catalogPlugin)
    expect(ctx.modelCatalog.list()).toEqual([])
  })

  it('filters folded frames', () => {
    const narrowed = catalogPlugin.filterFrameSelector(VOLCENGINE_SEEDREAM_5_PRO_FRAME, {
      resolutions: ['1K', '2K'],
      ratios: ['1:1', '16:9'],
    })
    expect(narrowed.resolutions.map(option => option.value)).toEqual(['1K', '2K'])
    expect(narrowed.ratios.map(option => option.value)).toEqual(['1:1', '16:9'])
    expect(narrowed.sizes).toEqual({
      '1K': { '1:1': '1024x1024', '16:9': '1424x800' },
      '2K': { '1:1': '2048x2048', '16:9': '2816x1584' },
    })
  })
})
