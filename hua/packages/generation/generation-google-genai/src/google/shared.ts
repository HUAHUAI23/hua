/** Google GenAI 模型的任务配置与按输出计价规则。 */

import { ModelKeySchema } from '@hua/contracts'
import { GenerationTaskDraftSchema } from '@hua/generation'
import type { MediaInput, ModelCapabilities, ModelParamField, ModelSpec, PricingProfile } from '@hua/generation'
import { z } from 'zod'
import { splitFrameSelector } from '@hua/model-catalog'
import { normalizeMediaInput } from '@hua/model-catalog'

/** 目录与估价使用相同的档位和美元单价。 */
export interface GooglePricing extends PricingProfile {
  readonly billingMetric: 'image' | 'duration_second'
  readonly unitPrices: Readonly<Record<string, number>>
}

/** 供目录发布的 Google 模型能力。 */
export interface GoogleModelSpec extends ModelSpec {
  readonly pricingProfile: GooglePricing
}

type GoogleCapabilities = ModelCapabilities & { readonly maxOutputs: number }

/** Google GenAI 请求格式。 */
export const GOOGLE_GENAI_FORMAT = 'google-genai'

/** 生图与视频共用的提示词限制。 */
export const prompt = z.string().trim().min(1).max(32_000)

const media = GenerationTaskDraftSchema.shape.media.unwrap().transform(items =>
  items.map(normalizeMediaInput),
)

interface GoogleModel<P extends Record<string, unknown>> {
  readonly model: string
  readonly displayName: string
  readonly description?: string
  readonly capabilities: GoogleCapabilities
  readonly aspectRatios: readonly string[]
  readonly resolutions: readonly string[]
  readonly usageAmount: z.ZodType<number>
  readonly acceptsUsage?: (pricingKey: string, usageAmount: number) => boolean
  readonly fields: readonly ModelParamField[]
  readonly paramsSchema: z.ZodType<P>
  readonly acceptsMedia: (items: readonly MediaInput[], params: P) => boolean
  readonly resolveParams?: (params: P, items: readonly MediaInput[]) => P
  readonly unitPrices: GooglePricing['unitPrices']
  readonly usage: (params: P) => { pricingKey: string, usageAmount: number }
}

/**
 * @param model - 同时用于新任务校验和已保存配置解析的模型定义。
 * @returns 可以注册到 GEN 的模型规格。
 */
export function googleSpec<P extends Record<string, unknown>>(model: GoogleModel<P>): GoogleModelSpec {
  const { capabilities, paramsSchema, unitPrices } = model
  const { prompt: _prompt, ...defaults } = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .parse(paramsSchema.parse({ prompt: 'preview' }))
  const kind = capabilities.outputKind
  const billingMetric = kind === 'image' ? 'image' : 'duration_second'
  const config = z.strictObject({ params: paramsSchema, media }).refine(
    value => model.acceptsMedia(value.media, value.params),
    { message: 'Unsupported Google GenAI media combination', path: ['media'] },
  ).transform(value => ({
    params: model.resolveParams?.(value.params, value.media) ?? value.params,
    media: value.media,
  }))
  const pricing = z.strictObject({
    billingMetric: z.literal(billingMetric),
    pricingKey: z.enum(Object.keys(unitPrices)),
    usageAmount: model.usageAmount,
  }).refine(input => model.acceptsUsage?.(input.pricingKey, input.usageAmount) ?? true, {
    message: 'Unsupported usage amount for this pricing tier',
    path: ['usageAmount'],
  })
  return {
    key: ModelKeySchema.parse(`${kind}/google/${model.model}`),
    kind,
    displayName: model.displayName,
    ...(model.description === undefined ? {} : { description: model.description }),
    apiFormats: [GOOGLE_GENAI_FORMAT],
    capabilities,
    ui: {
      defaults,
      fields: model.fields,
      frame: splitFrameSelector({
        ratioKey: 'aspectRatio',
        ratios: model.aspectRatios,
        resolutionKey: kind === 'image' ? 'imageSize' : 'resolution',
        resolutions: model.resolutions,
      }),
    },
    paramsSchema,
    prepareConfig: input => config.parse(kind === 'image' ? {
      ...input, media: input.media.map(item => item.role === 'reference' ? { ...item, role: 'input' } : item),
    } : input),
    parseConfig: value => config.parse(value),
    collectInputResources: value => media.parse(value.media),
    getTaskMode: () => kind === 'image' ? 'sync' : 'async',
    getPricingInput: value => ({ billingMetric, ...model.usage(paramsSchema.parse(value.params)) }),
    priceParams: [kind === 'image' ? 'imageSize' : 'resolution'],
    pricingProfile: {
      currency: 'USD',
      billingMetric,
      tiers: Object.keys(unitPrices),
      unitPrices,
      estimate(input) {
        const { pricingKey, usageAmount } = pricing.parse(input)
        const metrics: Record<string, number> = kind === 'image' ? { images: usageAmount } : { durationSeconds: usageAmount }
        const rate = z.number().positive().parse(unitPrices[pricingKey])
        const amount = Math.round(rate * usageAmount * 1000) / 1000
        return { currency: 'USD', amount, metrics }
      },
    },
  }
}
