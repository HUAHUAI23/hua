/** Single-image generation parameters shared by validation, pricing and submission. */

import { MediaObjectIdSchema, ModelKeySchema } from '@hua/contracts'
import type { ModelSpec } from '@hua/generation'
import { z } from 'zod'

export const format = 'openai-images'
export const model = 'gpt-image-1'

const dimensions = {
  size: z.enum(['1024x1024', '1024x1536', '1536x1024']),
  quality: z.enum(['low', 'medium', 'high']),
}
const pricing = z.strictObject(dimensions)
const prompt = z.string().trim().min(1).max(32_000)
const maxImages = 16
const inputIds = z.array(MediaObjectIdSchema).min(1).max(maxImages)
export const imageConfig = z.strictObject({ prompt, ...dimensions, inputIds: inputIds.optional() })

// USD per output image, excluding prompt tokens. https://developers.openai.com/api/docs/models/gpt-image-1
const prices = {
  low: { square: 0.011, rectangle: 0.016 },
  medium: { square: 0.042, rectangle: 0.063 },
  high: { square: 0.167, rectangle: 0.25 },
}

/** GPT Image 1 generates one output from a prompt and optional ordered images. */
export const openAIImageSpec: ModelSpec = {
  key: ModelKeySchema.parse(`image/openai/${model}`),
  kind: 'image',
  displayName: 'GPT image 1',
  apiFormats: [format],
  capabilities: { outputKind: 'image', maxInlineBytesExclusive: 32_000_000, maxOutputs: 1, maxInputImages: maxImages, supportsReferenceImages: true },
  paramsSchema: z.strictObject({
    prompt,
    size: dimensions.size.default('1024x1024'),
    quality: dimensions.quality.default('medium'),
  }),
  prepareConfig: ({ params, media }) => media.length ? { ...params, inputIds: media.map(item => item.mediaObjectId) } : params,
  parseConfig: config => imageConfig.parse(config),
  getTaskMode: () => 'sync',
  collectInputResources: config => config.inputIds === undefined ? [] : inputIds.parse(config.inputIds)
    .map(mediaObjectId => ({ mediaObjectId, kind: 'image', role: 'reference' })),
  getPricingInput: ({ size, quality }) => pricing.parse({ size, quality }),
  priceParams: ['size', 'quality'],
  pricingProfile: {
    currency: 'USD',
    estimate(input) {
      const { size, quality } = pricing.parse(input)
      const amount = prices[quality][size === '1024x1024' ? 'square' : 'rectangle']
      return { currency: 'USD', amount, metrics: { images: 1 } }
    },
  },
}
