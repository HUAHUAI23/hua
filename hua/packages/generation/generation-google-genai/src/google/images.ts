/** Imagen 4 与 Gemini 生图，参考价只包含输出图片，见 https://ai.google.dev/gemini-api/docs/pricing 。 */

import type { MediaInput } from '@hua/generation'
import { z } from 'zod'
import { frameOptions } from '@hua/model-catalog'
import { googleSpec, prompt } from './shared.ts'

const imagenRatios = ['1:1', '3:4', '4:3', '9:16', '16:9'] as const
const proRatios = [...imagenRatios, '2:3', '3:2', '4:5', '5:4', '21:9'] as const
const flashRatios = [...proRatios, '1:4', '4:1', '1:8', '8:1'] as const
const imagenSizes = ['1K', '2K'] as const
const proSizes = [...imagenSizes, '4K'] as const
const flashSizes = ['512', ...proSizes] as const

function imageUsage(params: { imageSize: string, count: number }) {
  return { pricingKey: `size:${params.imageSize}`, usageAmount: params.count }
}

function countField(max: number) {
  return { key: 'count', label: '图片数量', kind: 'integer', section: 'basic', min: 1, max, step: 1, defaultValue: 1 } as const
}

const personGeneration = ['dont_allow', 'allow_adult', 'allow_all'] as const
const imagenMaxOutputs = 4
const imagenCount = z.int().min(1).max(imagenMaxOutputs)
const imagen = googleSpec({
  model: 'imagen-4.0-generate-001',
  displayName: 'Imagen 4',
  description: 'Requires a compatible connection. Imagen is retired on the Gemini API.',
  capabilities: {
    outputKind: 'image', inlineRequestMiB: 16, maxInputImages: 0, maxOutputs: imagenMaxOutputs,
  },
  aspectRatios: imagenRatios,
  resolutions: imagenSizes,
  usageAmount: imagenCount,
  paramsSchema: z.strictObject({
    prompt,
    aspectRatio: z.enum(imagenRatios).default('1:1'),
    imageSize: z.enum(imagenSizes).default('1K'),
    count: imagenCount.default(1),
    personGeneration: z.enum(personGeneration).default('allow_adult'),
  }),
  fields: [
    countField(imagenMaxOutputs),
    { key: 'personGeneration', label: '人物生成', kind: 'select', section: 'advanced', options: frameOptions(personGeneration) },
  ],
  acceptsMedia: items => items.length === 0,
  unitPrices: { 'size:1K': 0.04, 'size:2K': 0.04 },
  usage: imageUsage,
})

const maxInputImages = 14
const maxOutputs = 16
const geminiControls = [
  countField(maxOutputs),
  { key: 'webSearch', label: '网页搜索', kind: 'boolean', section: 'advanced' },
] as const
const thinkingLevels = ['minimal', 'high'] as const
const geminiCount = z.int().min(1).max(maxOutputs)
const gemini = {
  usageAmount: geminiCount,
  acceptsMedia: (items: readonly MediaInput[]) =>
    items.length <= maxInputImages && items.every(item =>
      item.kind === 'image' && (item.role === undefined || item.role === 'input')),
  usage: imageUsage,
}
const geminiCapabilities = { outputKind: 'image', inlineRequestMiB: 16, supportsReferenceImages: true, maxInputImages, maxOutputs } as const
const geminiFields = {
  prompt,
  count: geminiCount.default(1),
  webSearch: z.boolean().default(false),
}
const flash = googleSpec({
  ...gemini,
  fields: [
    ...geminiControls,
    { key: 'imageSearch', label: '图片搜索', kind: 'boolean', section: 'advanced' },
    { key: 'includeThoughts', label: '包含思考过程', kind: 'boolean', section: 'advanced' },
    { key: 'thinkingLevel', label: '思考强度', kind: 'select', section: 'advanced', options: frameOptions(thinkingLevels) },
  ],
  model: 'gemini-3.1-flash-image-preview',
  displayName: 'Gemini 3.1 Flash Image',
  capabilities: geminiCapabilities,
  aspectRatios: flashRatios,
  resolutions: flashSizes,
  paramsSchema: z.strictObject({
    ...geminiFields,
    aspectRatio: z.enum(flashRatios).default('1:1'),
    imageSize: z.enum(flashSizes).default('1K'),
    imageSearch: z.boolean().default(false),
    includeThoughts: z.boolean().default(false),
    thinkingLevel: z.enum(thinkingLevels).optional(),
  }),
  unitPrices: { 'size:512': 0.045, 'size:1K': 0.067, 'size:2K': 0.101, 'size:4K': 0.151 },
})
const pro = googleSpec({
  ...gemini,
  fields: geminiControls,
  model: 'gemini-3-pro-image-preview',
  displayName: 'Gemini 3 Pro Image',
  capabilities: geminiCapabilities,
  aspectRatios: proRatios,
  resolutions: proSizes,
  paramsSchema: z.strictObject({
    ...geminiFields,
    aspectRatio: z.enum(proRatios).default('1:1'),
    imageSize: z.enum(proSizes).default('1K'),
    imageSearch: z.literal(false).default(false),
    includeThoughts: z.literal(false).default(false),
  }),
  unitPrices: { 'size:1K': 0.134, 'size:2K': 0.134, 'size:4K': 0.24 },
})

/** 同步生图模型。 */
export const googleImageSpecs = [imagen, flash, pro] as const
