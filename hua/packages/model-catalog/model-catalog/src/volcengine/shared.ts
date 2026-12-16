/** Shared constants, media schemas, and pricing helpers for Volcengine Ark ModelSpecs. */

import { MediaObjectIdSchema, ModelKeySchema, type ModelKey } from '@hua/contracts'
import {
  GenerationError,
  type CostEstimate,
  type GenerationKind,
  type MediaInput,
  type PricingBillingMetric,
  type PricingInput,
  type PricingProfile,
} from '@hua/generation'
import { z } from 'zod'

/** Provider identifier for Volcengine Ark models. */
export const VOLCENGINE_PROVIDER = 'volcengine'

/** API format identifier implemented by Volcengine Ark callers. */
export const VOLCENGINE_ARK_FORMAT = 'volcengine-ark'

/** Currency used by built-in Volcengine Ark reference pricing profiles. */
export const VOLCENGINE_REFERENCE_CURRENCY = 'CNY'

/**
 * Build a validated branded ModelKey for a Volcengine Ark model.
 * @param kind - Generation output kind.
 * @param model - Canonical Volcengine Ark model identifier.
 * @returns Branded ModelKey in `<kind>/volcengine/<model>` format.
 */
export function volcengineModelKey(kind: GenerationKind, model: string): ModelKey {
  return ModelKeySchema.parse(`${kind}/${VOLCENGINE_PROVIDER}/${model}`)
}

/** Runtime schema matching {@link MediaInput} inside persisted Volcengine task configs. */
export const VolcengineMediaInputSchema = z.strictObject({
  mediaObjectId: MediaObjectIdSchema,
  kind: z.enum(['image', 'video', 'audio']),
  role: z.enum(['reference', 'first_frame', 'last_frame', 'input']).optional(),
  metadata: z.strictObject({
    mimeType: z.string().trim().min(1).max(200).optional(),
    hasAlpha: z.boolean().optional(),
    durationSeconds: z.number().optional(),
  }).optional(),
})

/**
 * Normalize one validated media input by omitting empty optional properties.
 * @param input - Parsed media input entry.
 * @returns Clean {@link MediaInput} copy safe for persistence and caller replay.
 */
export function normalizeMediaInput(input: z.output<typeof VolcengineMediaInputSchema>): MediaInput {
  const { role, metadata, ...base } = input
  const cleanMetadata = metadata === undefined ? undefined : {
    ...(metadata.mimeType === undefined ? {} : { mimeType: metadata.mimeType }),
    ...(metadata.hasAlpha === undefined ? {} : { hasAlpha: metadata.hasAlpha }),
    ...(metadata.durationSeconds === undefined ? {} : { durationSeconds: metadata.durationSeconds }),
  }
  return {
    ...base,
    ...(role === undefined ? {} : { role }),
    ...(cleanMetadata === undefined || Object.keys(cleanMetadata).length === 0 ? {} : { metadata: cleanMetadata }),
  }
}

/**
 * Validate media item counts against minimum and maximum bounds.
 * @param label - Model and slot name for diagnostics.
 * @param count - Actual media item count.
 * @param bounds - Optional minimum and required maximum counts.
 */
export function assertMediaCount(
  label: string,
  count: number,
  bounds: { readonly min?: number; readonly max: number },
): void {
  if (bounds.min !== undefined && count < bounds.min) {
    throw new GenerationError(`${label} requires at least ${bounds.min} item(s).`, 'HUA_GEN_INVALID_CONFIG')
  }
  if (count > bounds.max) {
    throw new GenerationError(`${label} supports at most ${bounds.max} item(s).`, 'HUA_GEN_UNSUPPORTED')
  }
}

/**
 * Build a Volcengine reference pricing profile backed by integer fen unit prices.
 * Reference rates mirror Mina's baseline scale (100 credits = 1 CNY) until M2 cloud units freeze.
 * @param input - Billing metric, metric output key, and fen-per-unit table keyed by pricing tier.
 * @returns Deterministic {@link PricingProfile} that rejects unknown tiers or invalid quantities.
 */
export function createVolcenginePricingProfile(input: {
  readonly billingMetric: PricingBillingMetric
  readonly metricKey: 'images' | 'durationSeconds'
  readonly unitFenByTier: Readonly<Record<string, number>>
}): PricingProfile {
  const unitFenByTier = new Map<string, number>(Object.entries(input.unitFenByTier))
  const tiers = [...unitFenByTier.keys()]
  const inputSchema = z.strictObject({
    pricingKey: z.string().min(1),
    billingMetric: z.literal(input.billingMetric),
    usageAmount: z.number().positive(),
  })
  return {
    currency: VOLCENGINE_REFERENCE_CURRENCY,
    billingMetric: input.billingMetric,
    tiers,
    estimate(raw: PricingInput): CostEstimate {
      const parsed = inputSchema.parse(raw)
      const unitFen = unitFenByTier.get(parsed.pricingKey)
      if (unitFen === undefined) {
        throw new GenerationError(`Unsupported pricing tier: ${parsed.pricingKey}`, 'HUA_GEN_INVALID_CONFIG')
      }
      const amount = Math.round(unitFen * parsed.usageAmount) / 100
      return {
        currency: VOLCENGINE_REFERENCE_CURRENCY,
        amount,
        metrics: { [input.metricKey]: parsed.usageAmount },
      }
    },
  }
}
