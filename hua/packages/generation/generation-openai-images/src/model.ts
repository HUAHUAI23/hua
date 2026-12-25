/** Single-image generation parameters shared by validation, pricing and submission. */

import { ModelKeySchema } from '@hua/contracts'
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
export const imageConfig = z.strictObject({ prompt, ...dimensions })

// USD per output image, excluding prompt tokens. https://developers.openai.com/api/docs/models/gpt-image-1
const prices = {
  low: { square: 0.011, rectangle: 0.016 },
  medium: { square: 0.042, rectangle: 0.063 },
  high: { square: 0.167, rectangle: 0.25 },
}

/** M1 text-only subset of the built-in GPT Image 1 catalog entry. */
export const openAIImageSpec: ModelSpec = {
  key: ModelKeySchema.parse(`image/openai/${model}`),
  kind: 'image',
  displayName: 'GPT image 1',
  apiFormats: [format],
  capabilities: { outputKind: 'image', maxOutputs: 1 },
  paramsSchema: z.strictObject({
    prompt,
    size: dimensions.size.default('1024x1024'),
    quality: dimensions.quality.default('medium'),
  }),
  prepareConfig: ({ params }) => params,
  parseConfig: config => imageConfig.parse(config),
  getTaskMode: () => 'sync',
  collectInputResources: () => [],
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
