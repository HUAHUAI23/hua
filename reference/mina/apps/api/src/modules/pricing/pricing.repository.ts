import type { PricingRule, PricingSubjectKind } from '@mina/contracts/modules/pricing'
import type { BillingMetric } from '@mina/contracts/modules/tasks'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
} from '@mina/contracts/modules/tasks/image-model-params'
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, VOLCENGINE_SEEDANCE_2_5_MODEL, VOLCENGINE_VIDEO_RESOLUTIONS } from '@mina/contracts/modules/tasks/video-model-params'

/** The identity pricing matches on, minus the tier, which is resolved in memory. */
export interface PricingRuleMatchQuery {
  billingMetric: BillingMetric
  model: string
  provider: string
  taskKind: PricingSubjectKind
}

export interface PricingRepository {
  /**
   * Every rule, in priority order. This is the administration console's read;
   * the hot paths below narrow in SQL instead, because pricing is consulted on
   * every task start and every model-catalog render.
   */
  listRules(): Promise<PricingRule[]>
  /**
   * The rules that could price one request: the exact model, plus the
   * provider's `default` catch-all. Tier and window are still settled in
   * memory, where the precedence rules live.
   */
  listMatchingRules(query: PricingRuleMatchQuery): Promise<PricingRule[]>
  /** `taskKind:provider:model` for every rule whose window is open at `at`. */
  listActiveModelKeys(at: Date): Promise<string[]>
}

/** The wildcard model id a provider-wide rule is written against. */
export const PRICING_DEFAULT_MODEL = 'default'

const nowIso = new Date('2026-01-01T00:00:00.000Z').toISOString()

/**
 * 平台积分单价（每张），按质量档位计价；并非 OpenAI 美元报价。`auto` 由上游自选档位，按 high 计。
 * Sunburst 定位精修，单价高于 Flare。
 */
const openAiImageCredits: ReadonlyArray<readonly [model: string, slug: string, prices: Readonly<Record<string, number>>]> = [
  [OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, 'gpt_image_25_sunburst', { auto: 60, low: 10, medium: 30, high: 60, xhigh: 90, max: 120 }],
  [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, 'gpt_image_25_flare', { auto: 40, low: 10, medium: 20, high: 40, xhigh: 60, max: 80 }],
  // 2.6 initially follows the corresponding 2.5 platform credit tiers; these are not USD token prices.
  [OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL, 'gpt_image_26_sunburst', { auto: 60, low: 10, medium: 30, high: 60, xhigh: 90, max: 120 }],
  [OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, 'gpt_image_26_flare', { auto: 40, low: 10, medium: 20, high: 40, xhigh: 60, max: 80 }],
]

/** Default platform prices are expressed in the current credit unit (100 credits = ¥1). */
export const createDefaultPricingRules = (): PricingRule[] => [
  ...openAiImageCredits.flatMap(([model, slug, prices]) => Object.entries(prices).map(([quality, unitPrice]): PricingRule => ({
    id: `price_openai_${slug}_${quality}`,
    taskKind: 'image_generation',
    provider: 'openai',
    model,
    pricingKey: `quality:${quality}`,
    billingMetric: 'image',
    unitPrice,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  }))),
  // 2.5 暂沿用平台 Seedance 2.0 的积分单价，并非上游人民币报价。
  ...VOLCENGINE_VIDEO_RESOLUTIONS.map((resolution): PricingRule => ({
    id: `price_volcengine_seedance_25_${resolution}_duration`,
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: VOLCENGINE_SEEDANCE_2_5_MODEL,
    pricingKey: `resolution:${resolution}`,
    billingMetric: 'duration_second',
    unitPrice: resolution === '1080p' ? 80 : 50,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  })),
  // Temporary Mina platform prices; official Volcengine pricing is not encoded here.
  ...(['480p', '720p'] as const).map((resolution): PricingRule => ({
    id: `price_volcengine_seedance_20_mini_${resolution}_duration`,
    taskKind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
    pricingKey: `resolution:${resolution}`, billingMetric: 'duration_second', unitPrice: 40,
    currency: 'credit', activeFrom: nowIso, priority: 10,
  })),
  ...(['480p', '720p'] as const).map((resolution): PricingRule => ({
    id: `price_volcengine_seedance_25_flash_${resolution}_duration`,
    taskKind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
    pricingKey: `resolution:${resolution}`, billingMetric: 'duration_second', unitPrice: 50,
    currency: 'credit', activeFrom: nowIso, priority: 10,
  })),
  // Pro 沿用平台 Seedream 的积分单价；auto/自定义尺寸与命名档位均可估价。
  ...['1K', '1.5K', '2K', 'auto', 'custom'].map((size): PricingRule => ({
    id: `price_volcengine_seedream_50_pro_${size.toLowerCase().replace('.', '_')}`,
    taskKind: 'image_generation',
    provider: 'volcengine',
    model: VOLCENGINE_SEEDREAM_5_PRO_MODEL,
    pricingKey: `size:${size}`,
    billingMetric: 'image',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  })),
  // Seedream 5.5 uses the same platform credit unit across its named, auto,
  // and custom-size tiers; the tier still needs its own rule so catalog
  // availability and estimates match the model spec's pricing profile.
  ...['1K', '1.5K', '2K', 'auto', 'custom'].map((size): PricingRule => ({
    id: `price_volcengine_seedream_55_${size.toLowerCase().replace('.', '_')}`,
    taskKind: 'image_generation',
    provider: 'volcengine',
    model: VOLCENGINE_SEEDREAM_5_5_MODEL,
    pricingKey: `size:${size}`,
    billingMetric: 'image',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  })),
  {
    id: 'price_image_dev_image',
    taskKind: 'image_generation',
    provider: 'dev',
    model: 'dev-image',
    billingMetric: 'image',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_video_720p_duration',
    taskKind: 'video_generation',
    provider: 'dev',
    model: 'dev-video',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 50,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 20,
  },
  {
    id: 'price_video_1080p_duration',
    taskKind: 'video_generation',
    provider: 'dev',
    model: 'dev-video',
    pricingKey: 'resolution:1080p',
    billingMetric: 'duration_second',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 30,
  },
  {
    id: 'price_google_gemini_flash_image_1k',
    taskKind: 'image_generation',
    provider: 'google',
    model: 'gemini-3.1-flash-image-preview',
    pricingKey: 'size:1K',
    billingMetric: 'image',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_google_gemini_pro_image_1k',
    taskKind: 'image_generation',
    provider: 'google',
    model: 'gemini-3-pro-image-preview',
    pricingKey: 'size:1K',
    billingMetric: 'image',
    unitPrice: 20,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_google_veo_preview_720p_duration',
    taskKind: 'video_generation',
    provider: 'google',
    model: 'veo-3.1-generate-preview',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_google_veo_fast_720p_duration',
    taskKind: 'video_generation',
    provider: 'google',
    model: 'veo-3.1-fast-generate-preview',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 60,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_20_480p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-2-0-260128',
    pricingKey: 'resolution:480p',
    billingMetric: 'duration_second',
    unitPrice: 50,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_20_720p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-2-0-260128',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 50,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_20_1080p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-2-0-260128',
    pricingKey: 'resolution:1080p',
    billingMetric: 'duration_second',
    unitPrice: 80,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_20_fast_480p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-2-0-fast-260128',
    pricingKey: 'resolution:480p',
    billingMetric: 'duration_second',
    unitPrice: 40,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_20_fast_720p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-2-0-fast-260128',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 40,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_15_480p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-1-5-pro-251215',
    pricingKey: 'resolution:480p',
    billingMetric: 'duration_second',
    unitPrice: 70,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_15_720p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-1-5-pro-251215',
    pricingKey: 'resolution:720p',
    billingMetric: 'duration_second',
    unitPrice: 70,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_volcengine_seedance_15_1080p_duration',
    taskKind: 'video_generation',
    provider: 'volcengine',
    model: 'doubao-seedance-1-5-pro-251215',
    pricingKey: 'resolution:1080p',
    billingMetric: 'duration_second',
    unitPrice: 100,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
  {
    id: 'price_ai_chat_default_token',
    taskKind: 'ai_chat',
    provider: 'mina-ai',
    model: 'default',
    billingMetric: 'token',
    unitPrice: 0.01,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 1,
  },
  {
    id: 'price_knowledge_text_embedding_3_small_token',
    taskKind: 'ai_chat',
    provider: 'knowledge-platform',
    model: 'text-embedding-3-small',
    billingMetric: 'token',
    // Platform credit price, following the existing default token rate; not USD supplier cost.
    unitPrice: 0.01,
    currency: 'credit',
    activeFrom: nowIso,
    priority: 10,
  },
]
