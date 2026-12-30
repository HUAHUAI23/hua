/** Veo 3.1 带音频视频的每秒参考价，见 https://cloud.google.com/vertex-ai/generative-ai/pricing 。 */

import type { MediaInput } from '@hua/generation'
import { z } from 'zod'
import { frameOptions } from '@hua/model-catalog'
import { googleSpec, prompt } from './shared.ts'

const aspectRatios = ['16:9', '9:16'] as const
const resolutions = ['720p', '1080p', '4k'] as const
const durationSeconds = [4, 6, 8] as const
const personGeneration = ['allow_all', 'allow_adult'] as const
const maxReferenceImages = 3

function pricingKey(resolution: string): string {
  return `resolution:${resolution}`
}

function acceptsDuration(tier: string, seconds: number): boolean {
  return tier === pricingKey('720p') || seconds === 8
}

const paramsSchema = z.strictObject({
  prompt,
  aspectRatio: z.enum(aspectRatios).default('16:9'),
  durationSeconds: z.literal(durationSeconds).default(8),
  personGeneration: z.enum(personGeneration).optional(),
  resolution: z.enum(resolutions).default('720p'),
}).refine(params => acceptsDuration(pricingKey(params.resolution), params.durationSeconds), {
  message: 'Veo 1080p and 4k require eight seconds',
  path: ['durationSeconds'],
})

type VeoParams = z.output<typeof paramsSchema>

function acceptsMedia(items: readonly MediaInput[], params: VeoParams): boolean {
  if (items.length === 0) return true
  if (items.some(item => item.kind !== 'image')) return false
  if (items.every(item => item.role === 'reference')) {
    return items.length <= maxReferenceImages && params.durationSeconds === 8
  }
  return items.filter(item => item.role === 'first_frame').length === 1
    && (items.length === 1 || (items.length === 2 && items.some(item => item.role === 'last_frame')))
}

const veo = {
  description: 'Requires a compatible connection. Veo 3.1 Preview is retired on the Gemini API.',
  capabilities: {
    outputKind: 'video', maxOutputs: 1, inlineRequestMiB: 16, acceptsWebp: false,
    exclusiveFrameMode: true, personGenerationByMedia: true, referenceDurationSeconds: 8,
    maxInputImages: maxReferenceImages, maxReferenceImages,
    minInputImageWidth: 320, minInputImageHeight: 320,
    supportsFirstFrame: true, supportsLastFrame: true, supportsReferenceImages: true,
  },
  aspectRatios,
  resolutions,
  usageAmount: z.literal(durationSeconds),
  acceptsUsage: acceptsDuration,
  fields: [
    { key: 'durationSeconds', label: '时长（秒）', kind: 'integer', section: 'basic', min: durationSeconds[0], max: durationSeconds[2], step: 2,
      durationLimits: [
        ...resolutions.map(resolution => ({ resolution, values: durationSeconds.filter(seconds => acceptsDuration(pricingKey(resolution), seconds)) })),
        { referenceImages: true, values: [8] },
      ] },
    { key: 'personGeneration', label: '人物生成', kind: 'select', section: 'advanced', options: frameOptions(personGeneration) },
  ],
  paramsSchema,
  acceptsMedia,
  resolveParams(params: VeoParams, items: readonly MediaInput[]): VeoParams {
    const expected = items.length === 0 ? 'allow_all' : 'allow_adult'
    return { ...params, personGeneration: z.literal(expected).parse(params.personGeneration ?? expected) }
  },
  usage: (params: VeoParams) => ({
    pricingKey: pricingKey(params.resolution),
    usageAmount: params.durationSeconds,
  }),
} as const

/** 异步视频模型，标准版与 Fast 共用输入限制。 */
export const googleVideoSpecs = [
  googleSpec({
    ...veo,
    model: 'veo-3.1-generate-preview',
    displayName: 'Veo 3.1',
    unitPrices: { 'resolution:720p': 0.4, 'resolution:1080p': 0.4, 'resolution:4k': 0.6 },
  }),
  googleSpec({
    ...veo,
    model: 'veo-3.1-fast-generate-preview',
    displayName: 'Veo 3.1 Fast',
    unitPrices: { 'resolution:720p': 0.1, 'resolution:1080p': 0.12, 'resolution:4k': 0.3 },
  }),
] as const
