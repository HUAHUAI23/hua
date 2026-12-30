/** Built-in public generation model catalog with safe merge, views, and built-in specs. */

import type { Context } from '@deepseek-ai/cordis'
import type { ModelKey } from '@hua/contracts'
import { ModelKeySchema } from '@hua/contracts'
import type { ModelFrameSelector, ModelInfo, ModelParamField, ModelParamsUi, ModelSpec } from '@hua/generation'
import { GenerationError } from '@hua/generation'
import { z } from 'zod'
import { googleImageSpecs } from './google/images.ts'
import { googleVideoSpecs } from './google/veo.ts'
import { registerModels } from './register.ts'
import { VOLCENGINE_ARK_MODEL_SPECS } from './volcengine/index.ts'

export { filterFrameSelector, foldedFrameSelector, frameOptions, splitFrameSelector } from './frame.ts'
export * from './volcengine/index.ts'
export * from './vendors.ts'
export { GOOGLE_GENAI_FORMAT, type GoogleModelSpec } from './google/shared.ts'

/** 内置 Google GenAI 生图和视频模型。 */
export const GOOGLE_GENAI_MODEL_SPECS = [...googleImageSpecs, ...googleVideoSpecs] as const

const builtInSpecs = [...VOLCENGINE_ARK_MODEL_SPECS, ...GOOGLE_GENAI_MODEL_SPECS]

/** A catalog entry contains public metadata only. */
export interface CatalogEntry extends ModelInfo {
  readonly version: number
  /** 按计价档位列出的每张图片或每秒视频的参考单价。 */
  readonly pricing: ModelInfo['pricing'] & { readonly unitPrices?: Readonly<Record<string, number>> }
}

const CatalogOptionSchema = z.strictObject({
  label: z.string().trim().min(1).max(200),
  value: z.string().trim().min(1).max(200),
})

const CatalogParamFieldSchema = z.strictObject({
  key: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
  kind: z.enum(['select', 'number', 'integer', 'boolean', 'slider', 'text']),
  section: z.enum(['basic', 'advanced']),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  options: z.array(CatalogOptionSchema).max(128).optional(),
})

const CatalogFrameSelectorSchema = z.strictObject({
  ratioKey: z.string().trim().min(1).max(100).optional(),
  ratios: z.array(CatalogOptionSchema).max(64),
  resolutionKey: z.string().trim().min(1).max(100),
  resolutions: z.array(CatalogOptionSchema).max(64),
  sizes: z.record(z.string(), z.record(z.string(), z.string().trim().min(1).max(64))).optional(),
})

const CatalogParamsUiSchema = z.strictObject({
  defaults: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  fields: z.array(CatalogParamFieldSchema).max(64),
  frame: CatalogFrameSelectorSchema.optional(),
})

/** External catalog entry schema. Internal functions and credentials cannot enter this schema. */
export const CatalogEntrySchema = z.strictObject({
  key: ModelKeySchema,
  kind: z.enum(['image', 'video', 'audio']),
  displayName: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).optional(),
  apiFormats: z.array(z.string().trim().min(1).max(100)).max(16),
  capabilities: z.strictObject({
    inlineRequestMiB: z.number().int().positive().optional(),
    maxInlineBytesExclusive: z.number().int().positive().optional(),
    acceptsWebp: z.boolean().optional(),
    referenceVideoRequiresHttps: z.boolean().optional(),
    exclusiveFrameMode: z.boolean().optional(),
    adaptiveFirstFrame: z.boolean().optional(),
    audioNeedsVisualReference: z.boolean().optional(),
    personGenerationByMedia: z.boolean().optional(),
    referenceDurationSeconds: z.number().int().positive().optional(),
    maxInputImages: z.number().int().nonnegative().optional(),
    maxInputVideos: z.number().int().nonnegative().optional(),
    maxInputAudio: z.number().int().nonnegative().optional(),
    maxReferenceImages: z.number().int().nonnegative().optional(),
    maxReferenceVideos: z.number().int().nonnegative().optional(),
    maxReferenceAudio: z.number().int().nonnegative().optional(),
    minInputImageWidth: z.number().int().positive().optional(),
    minInputImageHeight: z.number().int().positive().optional(),
    supportsFirstFrame: z.boolean().optional(),
    supportsLastFrame: z.boolean().optional(),
    supportsReferenceImages: z.boolean().optional(),
    supportsReferenceVideos: z.boolean().optional(),
    supportsReferenceAudio: z.boolean().optional(),
    supportsLastFrameOutput: z.boolean().optional(),
    outputKind: z.enum(['image', 'video', 'audio']),
    maxOutputs: z.number().int().positive().optional(),
  }),
  pricing: z.strictObject({
    currency: z.string().trim().min(1).max(12),
    billingMetric: z.enum(['image', 'duration_second', 'token']).optional(),
    tiers: z.array(z.string().trim().min(1).max(100)).max(64).optional(),
    unitPrices: z.record(z.string().min(1).max(100), z.number().positive()).optional(),
  }).refine(({ unitPrices, tiers, billingMetric }) => unitPrices === undefined || (
    billingMetric !== undefined && tiers !== undefined && tiers.length > 0
    && Object.keys(unitPrices).length === tiers.length && new Set(tiers).size === tiers.length
    && tiers.every(tier => Object.hasOwn(unitPrices, tier))
  ), { message: 'Unit prices must match the declared pricing tiers' }),
  ui: CatalogParamsUiSchema.optional(),
  version: z.number().int().nonnegative(),
})

/** Public catalog input accepted by {@link ModelCatalog.merge}. */
export type CatalogInput = z.input<typeof CatalogEntrySchema>

/** A read-only catalog with deterministic duplicate and version handling. */
export class ModelCatalog {
  readonly #entries = new Map<string, CatalogEntry>()

  /**
   * @param entries - Initial public entries. Duplicate keys are rejected.
   */
  constructor(entries: readonly CatalogInput[] = []) {
    this.merge(entries)
  }

  /** Merge entries and reject duplicate keys in the input or existing catalog. */
  merge(entries: readonly CatalogInput[]): void {
    const seen = new Set<string>()
    const pending = new Map<string, CatalogEntry>()
    for (const raw of entries) {
      const entry = normalizeEntry(CatalogEntrySchema.parse(raw))
      const key = String(entry.key)
      if (seen.has(key) || this.#entries.has(key)) {
        throw new GenerationError(`Model catalog contains a duplicate key: ${key}`, 'HUA_GEN_DUPLICATE_MODEL')
      }
      seen.add(key)
      pending.set(key, entry)
    }
    for (const [key, entry] of pending) this.#entries.set(key, entry)
  }

  /** Return catalog entries in key order. */
  list(kind?: CatalogEntry['kind']): readonly CatalogEntry[] {
    return [...this.#entries.values()]
      .filter(entry => kind === undefined || entry.kind === kind)
      .sort((left, right) => String(left.key).localeCompare(String(right.key)))
      .map(entry => cloneEntry(entry))
  }

  /** Return a public view or fail if the model is unknown. */
  get(key: ModelKey): CatalogEntry {
    const entry = this.#entries.get(String(key))
    if (entry === undefined) throw new GenerationError(`Unknown generation model: ${String(key)}`, 'HUA_GEN_MODEL_NOT_FOUND')
    return cloneEntry(entry)
  }

  /** Return a view suitable for UI and settings consumers. */
  publicView(): readonly CatalogEntry[] { return this.list() }

  /** Check whether the catalog contains a key. */
  has(key: ModelKey): boolean { return this.#entries.has(String(key)) }

  /** Remove all entries. */
  clear(): void { this.#entries.clear() }
}

/**
 * Convert a ModelSpec view to a catalog entry without retaining executable fields.
 * @param spec - ModelSpec whose public metadata should be published.
 * @param version - Monotonic catalog entry version (defaults to 1).
 * @returns Validated public {@link CatalogEntry}.
 */
export function catalogEntryFromSpec(spec: ModelSpec, version = 1): CatalogEntry {
  const view = {
    key: spec.key,
    kind: spec.kind,
    displayName: spec.displayName,
    ...(spec.description === undefined ? {} : { description: spec.description }),
    apiFormats: [...(spec.apiFormats ?? [])],
    capabilities: { ...spec.capabilities },
    pricing: {
      currency: spec.pricingProfile.currency,
      ...('unitPrices' in spec.pricingProfile ? { unitPrices: spec.pricingProfile.unitPrices } : {}),
      ...(spec.pricingProfile.billingMetric === undefined ? {} : { billingMetric: spec.pricingProfile.billingMetric }),
      ...(spec.pricingProfile.tiers === undefined ? {} : { tiers: [...spec.pricingProfile.tiers] }),
    },
    ...(spec.ui === undefined ? {} : { ui: cloneParamsUi(spec.ui) }),
  }
  return normalizeEntry(CatalogEntrySchema.parse({ ...view, version }))
}

function toCatalogInput(entry: CatalogEntry): CatalogInput {
  return {
    key: String(entry.key),
    kind: entry.kind,
    displayName: entry.displayName,
    ...(entry.description === undefined ? {} : { description: entry.description }),
    apiFormats: [...entry.apiFormats],
    capabilities: { ...entry.capabilities },
    pricing: {
      currency: entry.pricing.currency,
      ...(entry.pricing.unitPrices === undefined ? {} : { unitPrices: { ...entry.pricing.unitPrices } }),
      ...(entry.pricing.billingMetric === undefined ? {} : { billingMetric: entry.pricing.billingMetric }),
      ...(entry.pricing.tiers === undefined ? {} : { tiers: [...entry.pricing.tiers] }),
    },
    ...(entry.ui === undefined ? {} : {
      ui: {
        defaults: { ...entry.ui.defaults },
        fields: entry.ui.fields.map(field => ({
          key: field.key,
          label: field.label,
          kind: field.kind,
          section: field.section,
          ...(field.defaultValue === undefined ? {} : { defaultValue: field.defaultValue }),
          ...(field.min === undefined ? {} : { min: field.min }),
          ...(field.max === undefined ? {} : { max: field.max }),
          ...(field.step === undefined ? {} : { step: field.step }),
          ...(field.options === undefined ? {} : { options: field.options.map(option => ({ ...option })) }),
        })),
        ...(entry.ui.frame === undefined ? {} : {
          frame: {
            ...(entry.ui.frame.ratioKey === undefined ? {} : { ratioKey: entry.ui.frame.ratioKey }),
            ratios: entry.ui.frame.ratios.map(option => ({ ...option })),
            resolutionKey: entry.ui.frame.resolutionKey,
            resolutions: entry.ui.frame.resolutions.map(option => ({ ...option })),
            ...(entry.ui.frame.sizes === undefined ? {} : {
              sizes: Object.fromEntries(
                Object.entries(entry.ui.frame.sizes).map(([resolution, row]) => [resolution, { ...row }]),
              ),
            }),
          },
        }),
      },
    }),
    version: entry.version,
  }
}

/** Built-in public catalog entries: OpenAI GPT Image 1, Volcengine Ark and Google GenAI. */
export const BUILT_IN_CATALOG: readonly CatalogInput[] = [
  {
    key: 'image/openai/gpt-image-1',
    kind: 'image',
    displayName: 'GPT image 1',
    description: 'OpenAI image generation model.',
    apiFormats: ['openai-images'],
    capabilities: {
      outputKind: 'image',
      maxInputImages: 16,
      supportsReferenceImages: true,
      maxOutputs: 1,
    },
    pricing: { currency: 'USD' },
    version: 1,
  },
  ...builtInSpecs.map(spec => toCatalogInput(catalogEntryFromSpec(spec))),
]

function cloneFrameSelector(frame: ModelFrameSelector): ModelFrameSelector {
  return {
    ...(frame.ratioKey === undefined ? {} : { ratioKey: frame.ratioKey }),
    ratios: frame.ratios.map(option => ({ ...option })),
    resolutionKey: frame.resolutionKey,
    resolutions: frame.resolutions.map(option => ({ ...option })),
    ...(frame.sizes === undefined ? {} : {
      sizes: Object.fromEntries(
        Object.entries(frame.sizes).map(([resolution, row]) => [resolution, { ...row }]),
      ),
    }),
  }
}

function cloneParamField(field: ModelParamField): ModelParamField {
  return {
    key: field.key,
    label: field.label,
    kind: field.kind,
    section: field.section,
    ...(field.defaultValue === undefined ? {} : { defaultValue: field.defaultValue }),
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
    ...(field.step === undefined ? {} : { step: field.step }),
    ...(field.options === undefined ? {} : { options: field.options.map(option => ({ ...option })) }),
  }
}

function cloneParamsUi(ui: ModelParamsUi): ModelParamsUi {
  return {
    defaults: { ...ui.defaults },
    fields: ui.fields.map(cloneParamField),
    ...(ui.frame === undefined ? {} : { frame: cloneFrameSelector(ui.frame) }),
  }
}

function cloneEntry(entry: CatalogEntry): CatalogEntry {
  return {
    ...entry,
    apiFormats: [...entry.apiFormats],
    capabilities: { ...entry.capabilities },
    pricing: {
      currency: entry.pricing.currency,
      ...(entry.pricing.unitPrices === undefined ? {} : { unitPrices: { ...entry.pricing.unitPrices } }),
      ...(entry.pricing.billingMetric === undefined ? {} : { billingMetric: entry.pricing.billingMetric }),
      ...(entry.pricing.tiers === undefined ? {} : { tiers: [...entry.pricing.tiers] }),
    },
    ...(entry.ui === undefined ? {} : { ui: cloneParamsUi(entry.ui) }),
  }
}

function normalizeUi(input: z.output<typeof CatalogParamsUiSchema>): ModelParamsUi {
  return {
    defaults: { ...input.defaults },
    fields: input.fields.map(field => ({
      key: field.key,
      label: field.label,
      kind: field.kind,
      section: field.section,
      ...(field.defaultValue === undefined ? {} : { defaultValue: field.defaultValue }),
      ...(field.min === undefined ? {} : { min: field.min }),
      ...(field.max === undefined ? {} : { max: field.max }),
      ...(field.step === undefined ? {} : { step: field.step }),
      ...(field.options === undefined ? {} : { options: field.options.map(option => ({ ...option })) }),
    })),
    ...(input.frame === undefined ? {} : {
      frame: {
        ...(input.frame.ratioKey === undefined ? {} : { ratioKey: input.frame.ratioKey }),
        ratios: input.frame.ratios.map(option => ({ ...option })),
        resolutionKey: input.frame.resolutionKey,
        resolutions: input.frame.resolutions.map(option => ({ ...option })),
        ...(input.frame.sizes === undefined ? {} : {
          sizes: Object.fromEntries(
            Object.entries(input.frame.sizes).map(([resolution, row]) => [resolution, { ...row }]),
          ),
        }),
      },
    }),
  }
}

function normalizeEntry(entry: z.output<typeof CatalogEntrySchema>): CatalogEntry {
  const capabilities = normalizeCapabilities(entry.capabilities)
  return {
    key: entry.key,
    kind: entry.kind,
    displayName: entry.displayName,
    ...(entry.description === undefined ? {} : { description: entry.description }),
    apiFormats: [...entry.apiFormats],
    capabilities,
    pricing: {
      currency: entry.pricing.currency,
      ...(entry.pricing.unitPrices === undefined ? {} : { unitPrices: { ...entry.pricing.unitPrices } }),
      ...(entry.pricing.billingMetric === undefined ? {} : { billingMetric: entry.pricing.billingMetric }),
      ...(entry.pricing.tiers === undefined ? {} : { tiers: [...entry.pricing.tiers] }),
    },
    ...(entry.ui === undefined ? {} : { ui: normalizeUi(entry.ui) }),
    version: entry.version,
  }
}

function normalizeCapabilities(input: z.output<typeof CatalogEntrySchema>['capabilities']): ModelInfo['capabilities'] {
  return {
    outputKind: input.outputKind,
    ...(input.inlineRequestMiB === undefined ? {} : { inlineRequestMiB: input.inlineRequestMiB }),
    ...(input.maxInlineBytesExclusive === undefined ? {} : { maxInlineBytesExclusive: input.maxInlineBytesExclusive }),
    ...(input.acceptsWebp === undefined ? {} : { acceptsWebp: input.acceptsWebp }),
    ...(input.referenceVideoRequiresHttps === undefined ? {} : { referenceVideoRequiresHttps: input.referenceVideoRequiresHttps }),
    ...(input.exclusiveFrameMode === undefined ? {} : { exclusiveFrameMode: input.exclusiveFrameMode }),
    ...(input.adaptiveFirstFrame === undefined ? {} : { adaptiveFirstFrame: input.adaptiveFirstFrame }),
    ...(input.audioNeedsVisualReference === undefined ? {} : { audioNeedsVisualReference: input.audioNeedsVisualReference }),
    ...(input.personGenerationByMedia === undefined ? {} : { personGenerationByMedia: input.personGenerationByMedia }),
    ...(input.referenceDurationSeconds === undefined ? {} : { referenceDurationSeconds: input.referenceDurationSeconds }),
    ...(input.maxInputImages === undefined ? {} : { maxInputImages: input.maxInputImages }),
    ...(input.maxInputVideos === undefined ? {} : { maxInputVideos: input.maxInputVideos }),
    ...(input.maxInputAudio === undefined ? {} : { maxInputAudio: input.maxInputAudio }),
    ...(input.maxReferenceImages === undefined ? {} : { maxReferenceImages: input.maxReferenceImages }),
    ...(input.maxReferenceVideos === undefined ? {} : { maxReferenceVideos: input.maxReferenceVideos }),
    ...(input.maxReferenceAudio === undefined ? {} : { maxReferenceAudio: input.maxReferenceAudio }),
    ...(input.minInputImageWidth === undefined ? {} : { minInputImageWidth: input.minInputImageWidth }),
    ...(input.minInputImageHeight === undefined ? {} : { minInputImageHeight: input.minInputImageHeight }),
    ...(input.supportsFirstFrame === undefined ? {} : { supportsFirstFrame: input.supportsFirstFrame }),
    ...(input.supportsLastFrame === undefined ? {} : { supportsLastFrame: input.supportsLastFrame }),
    ...(input.supportsReferenceImages === undefined ? {} : { supportsReferenceImages: input.supportsReferenceImages }),
    ...(input.supportsReferenceVideos === undefined ? {} : { supportsReferenceVideos: input.supportsReferenceVideos }),
    ...(input.supportsReferenceAudio === undefined ? {} : { supportsReferenceAudio: input.supportsReferenceAudio }),
    ...(input.supportsLastFrameOutput === undefined ? {} : { supportsLastFrameOutput: input.supportsLastFrameOutput }),
    ...(input.maxOutputs === undefined ? {} : { maxOutputs: input.maxOutputs }),
  }
}

/** Package name used by the Host profile. */
export const name = 'hua-model-catalog'

declare module '@deepseek-ai/cordis' {
  interface Context { modelCatalog: ModelCatalog }
}

/** Install the built-in public catalog and register built-in ModelSpecs when generation is loaded. */
export function apply(ctx: Context): void {
  const catalog = new ModelCatalog(BUILT_IN_CATALOG)
  ctx.effect(() => {
    ctx.provide('modelCatalog', catalog)
    return () => { catalog.clear() }
  }, 'hua-model-catalog.lifecycle')
  ctx.inject(['generation'], scoped => {
    scoped.effect(
      () => registerModels(scoped.generation.models, builtInSpecs),
      'hua-model-catalog.built-in-models',
    )
  })
}
