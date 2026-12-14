/** Built-in public generation model catalog with safe merge and views. */

import type { ModelInfo, ModelSpec, ModelSpecView } from '@hua/generation'
import { GenerationError } from '@hua/generation'
import type { ModelKey } from '@hua/contracts'
import { ModelKeySchema } from '@hua/contracts'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'

/** A catalog entry contains public metadata only. */
export interface CatalogEntry extends ModelInfo {
  readonly version: number
}

/** External catalog entry schema. Internal functions and credentials cannot enter this schema. */
export const CatalogEntrySchema = z.strictObject({
  key: ModelKeySchema,
  kind: z.enum(['image', 'video', 'audio']),
  displayName: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).optional(),
  apiFormats: z.array(z.string().trim().min(1).max(100)).max(16),
  capabilities: z.strictObject({
    maxInputImages: z.number().int().nonnegative().optional(),
    maxInputVideos: z.number().int().nonnegative().optional(),
    maxInputAudio: z.number().int().nonnegative().optional(),
    supportsFirstFrame: z.boolean().optional(),
    supportsLastFrame: z.boolean().optional(),
    supportsReferenceImages: z.boolean().optional(),
    supportsReferenceVideos: z.boolean().optional(),
    supportsReferenceAudio: z.boolean().optional(),
    outputKind: z.enum(['image', 'video', 'audio']),
    maxOutputs: z.number().int().positive().optional(),
  }),
  pricing: z.strictObject({ currency: z.string().trim().min(1).max(12) }),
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

/** One public image model used by the M1 catalog and adapter examples. */
export const BUILT_IN_CATALOG: readonly CatalogInput[] = [{
  key: 'image/openai/gpt-image-1',
  kind: 'image',
  displayName: 'GPT image 1',
  description: 'OpenAI image generation model.',
  apiFormats: ['openai-images'],
  capabilities: {
    outputKind: 'image',
    maxInputImages: 1,
    supportsReferenceImages: true,
    maxOutputs: 1,
  },
  pricing: { currency: 'USD' },
  version: 1,
}]

/** Convert a ModelSpec view to a catalog entry without retaining executable fields. */
export function catalogEntryFromSpec(spec: ModelSpec, version = 1): CatalogEntry {
  const view: ModelSpecView = {
    key: spec.key,
    kind: spec.kind,
    displayName: spec.displayName,
    ...(spec.description === undefined ? {} : { description: spec.description }),
    apiFormats: spec.apiFormats ?? [],
    capabilities: spec.capabilities,
    pricing: { currency: spec.pricingProfile.currency },
  }
  return normalizeEntry(CatalogEntrySchema.parse({ ...view, version }))
}

function cloneEntry(entry: CatalogEntry): CatalogEntry {
  return {
    ...entry,
    apiFormats: [...entry.apiFormats],
    capabilities: { ...entry.capabilities },
    pricing: { ...entry.pricing },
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
    pricing: { ...entry.pricing },
    version: entry.version,
  }
}

function normalizeCapabilities(input: z.output<typeof CatalogEntrySchema>['capabilities']): ModelInfo['capabilities'] {
  return {
    outputKind: input.outputKind,
    ...(input.maxInputImages === undefined ? {} : { maxInputImages: input.maxInputImages }),
    ...(input.maxInputVideos === undefined ? {} : { maxInputVideos: input.maxInputVideos }),
    ...(input.maxInputAudio === undefined ? {} : { maxInputAudio: input.maxInputAudio }),
    ...(input.supportsFirstFrame === undefined ? {} : { supportsFirstFrame: input.supportsFirstFrame }),
    ...(input.supportsLastFrame === undefined ? {} : { supportsLastFrame: input.supportsLastFrame }),
    ...(input.supportsReferenceImages === undefined ? {} : { supportsReferenceImages: input.supportsReferenceImages }),
    ...(input.supportsReferenceVideos === undefined ? {} : { supportsReferenceVideos: input.supportsReferenceVideos }),
    ...(input.supportsReferenceAudio === undefined ? {} : { supportsReferenceAudio: input.supportsReferenceAudio }),
    ...(input.maxOutputs === undefined ? {} : { maxOutputs: input.maxOutputs }),
  }
}

/** Package name used by the Host profile. */
export const name = 'hua-model-catalog'

declare module '@deepseek-ai/cordis' {
  interface Context { modelCatalog: ModelCatalog }
}

/** Install the built-in public catalog. */
export function apply(ctx: Context): void {
  const catalog = new ModelCatalog(BUILT_IN_CATALOG)
  ctx.effect(() => {
    ctx.provide('modelCatalog', catalog)
    return () => { catalog.clear() }
  }, 'hua-model-catalog.lifecycle')
}
