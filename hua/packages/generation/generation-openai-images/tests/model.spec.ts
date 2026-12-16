import { describe, expect, it } from 'vitest'
import { MediaObjectIdSchema } from '@hua/contracts'
import { HuaGenerationService } from '@hua/generation'
import { openAIImageSpec } from '../src/index.ts'

const model = openAIImageSpec.key
const service = new HuaGenerationService()
service.models.register(openAIImageSpec)

describe('GPT Image 1 text-to-image', () => {
  it('resolves the single-image settings before estimating the output cost', () => {
    const task = service.validate({ model, params: { prompt: '画一只猫' } })
    expect(task.mode).toBe('sync')
    expect(task.parsedConfig).toEqual({ prompt: '画一只猫', size: '1024x1024', quality: 'medium' })
    expect(task.pricingInput).toEqual({ size: '1024x1024', quality: 'medium' })
    expect(service.estimate(task)).toEqual({ currency: 'USD', amount: 0.042, metrics: { images: 1 } })
    const params = { prompt: '猫', size: '1536x1024', quality: 'high' }
    expect(service.estimate(service.validate({ model, params })).amount).toBe(0.25)
  })

  it.each([{}, { prompt: '  ' }, { prompt: '猫', n: 2 }, { prompt: '猫', size: '512x512' }, { prompt: '猫', apiKey: 'invalid' }])(
    'rejects invalid or extraneous fields %j', params => {
      expect(() => service.validate({ model, params })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))
    },
  )

  it('rejects image input before submission', () => {
    const mediaObjectId = MediaObjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b001')
    expect(() => service.validate({ model, params: { prompt: '猫' }, media: [{ mediaObjectId, kind: 'image' }] }))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))
  })
})
