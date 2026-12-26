/** Unified chat model pricing, user price persistence, and context/output limit resolution. */

import { symbols, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { Api, Model } from '@earendil-works/pi-ai'
import { builtinProviders, getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import type { BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import type { HuaDb, SqliteRow } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { findConnectionVendor } from '@hua/model-catalog'
import { z } from 'zod'
import type { ConnectionRecord } from './index.ts'
import { chatConnectionModels, connectionServes } from './vendors.ts'

/** Supported billing currencies for chat model token rates. */
export type LlmCurrency = 'CNY' | 'USD'

/** Per-million-token rates for a chat model. */
export interface LlmModelPriceRates {
  readonly currency: LlmCurrency
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** Input accepted when saving a user-configured chat model price. */
export interface LlmModelPriceInput {
  readonly provider: string
  readonly model: string
  readonly currency: LlmCurrency
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
}

/** Persisted user-configured chat model price record. */
export interface LlmModelPriceRecord extends LlmModelPriceRates {
  readonly provider: string
  readonly model: string
  readonly modelKey: string
  readonly updatedAt: number
}

/** Combined user override and built-in catalog price view for one chat model. */
export interface LlmModelPriceView {
  readonly provider: string
  readonly model: string
  readonly modelKey: string
  readonly effective?: LlmModelPriceRates & { readonly source: 'user' | 'builtin' }
  readonly user?: LlmModelPriceRecord
  readonly builtin?: LlmModelPriceRates
}

/** One row of the settings price list: a chat model's price view plus its provider's display name. */
export interface ChatModelPriceEntry extends LlmModelPriceView {
  readonly providerName: string
}

/** Deployment-configured per-call token budget ceilings bounded by the model's own capacities. */
export interface ChatModelLimitDefaults {
  readonly maxInputTokens?: number
  readonly maxOutputTokens: number
}

/** Validated model capacities and per-call budgets for one chat model route. */
export interface ResolvedChatModelLimits {
  readonly contextWindow: number
  readonly modelMaxOutputTokens: number
  readonly maxInputTokens: number
  readonly maxOutputTokens: number
}

/** Complete resolved chat model pricing, vision capability, and token limits. */
export interface ResolvedChatModelRoute {
  readonly provider: string
  readonly model: string
  readonly modelKey: string
  readonly info: LlmResolvedModelInfo
  readonly price: LlmModelPriceRates
  readonly priceSource: 'user' | 'builtin'
  readonly vision: boolean
  readonly limits: ResolvedChatModelLimits
}

/** Stable failure codes when resolving chat model pricing and limits. */
export type LlmModelPricingErrorCode =
  | 'HUA_LLM_MODEL_UNAVAILABLE'
  | 'HUA_LLM_PRICE_UNAVAILABLE'
  | 'HUA_LLM_LIMITS_UNAVAILABLE'

/** Structured failure naming the exact chat model that lacked pricing, limits, or availability. */
export class LlmModelPricingError extends HarnessError {
  readonly provider: string
  readonly model: string
  readonly modelKey: string

  constructor(
    override readonly code: LlmModelPricingErrorCode,
    provider: string,
    model: string,
    options?: ErrorOptions,
  ) {
    const modelKey = formatChatModelKey(provider, model)
    super(modelKey ? `${code}: ${modelKey}` : code, code, options)
    this.name = 'LlmModelPricingError'
    this.provider = provider
    this.model = model
    this.modelKey = modelKey
  }
}

const NonEmptyIdSchema = z.string().trim().min(1).max(200)
const RateSchema = z.number().min(0)

/** Boundary schema for saving user-configured chat model pricing. */
export const LlmModelPriceInputSchema = z.strictObject({
  provider: NonEmptyIdSchema,
  model: NonEmptyIdSchema,
  currency: z.enum(['CNY', 'USD']),
  input: RateSchema,
  output: RateSchema,
  cacheRead: RateSchema.optional(),
  cacheWrite: RateSchema.optional(),
})

/** Default output capability materialized by pi-ai on hand-declared BYOK routes. */
const DEFAULT_BYOK_MODEL_MAX_TOKENS = 128_000

/** Canonical upstream route aliases mapped to built-in catalog provider identifiers. */
const BUILTIN_UPSTREAM_ALIASES: Readonly<Record<string, string>> = {
  'deepseek-official': 'deepseek',
  'google-genai': 'google',
  'google-generative-ai': 'google',
  'gemini': 'google',
  'claude': 'anthropic',
  'anthropic-messages': 'anthropic',
  'openai-completions': 'openai',
  'openai-responses': 'openai',
  'kimi': 'moonshotai-cn',
  'moonshot': 'moonshotai-cn',
  'zhipu': 'zai-coding-cn',
  'bigmodel': 'zai-coding-cn',
}

interface BuiltInCatalogIndex {
  readonly modelsByProvider: ReadonlyMap<string, ReadonlyMap<string, Model<Api>>>
  readonly baseUrls: ReadonlyMap<string, string>
  readonly providersByHostname: ReadonlyMap<string, readonly string[]>
}

let catalogIndex: BuiltInCatalogIndex | undefined

function getBuiltInCatalogIndex(): BuiltInCatalogIndex {
  if (catalogIndex !== undefined) return catalogIndex
  const modelsByProvider = new Map<string, ReadonlyMap<string, Model<Api>>>()
  const providersByHostname = new Map<string, string[]>()
  const baseUrls = new Map<string, string>()
  for (const provider of builtinProviders()) {
    if (provider.baseUrl) baseUrls.set(provider.id, provider.baseUrl)
    const models = getBuiltinModels(provider.id as BuiltinProvider) as Model<Api>[]
    modelsByProvider.set(provider.id, new Map(models.map(item => [item.id, item])))
    const host = provider.baseUrl ? URL.parse(provider.baseUrl)?.hostname.toLowerCase() : undefined
    if (host) {
      const bucket = providersByHostname.get(host) ?? []
      if (!bucket.includes(provider.id)) bucket.push(provider.id)
      providersByHostname.set(host, bucket)
    }
  }
  catalogIndex = { modelsByProvider, baseUrls, providersByHostname }
  return catalogIndex
}

/**
 * Read one chat provider from the built-in catalog.
 * @param id - Built-in catalog provider id.
 * @returns Official address and models, or `undefined` when the catalog has no such provider.
 */
export function builtInChatProvider(id: string): {
  readonly baseUrl?: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
} | undefined {
  const { modelsByProvider, baseUrls } = getBuiltInCatalogIndex()
  const models = modelsByProvider.get(id)
  if (!models) return undefined
  const baseUrl = baseUrls.get(id)
  return {
    ...(baseUrl === undefined ? {} : { baseUrl }),
    models: [...models.values()].map(model => ({ id: model.id, name: model.name })),
  }
}

/**
 * Format a provider and model identifier into the canonical `provider/model` key.
 * @param provider - Provider route identifier.
 * @param model - Model identifier within the provider.
 * @returns Combined `provider/model` identifier, or the non-empty part when one is blank.
 */
export function formatChatModelKey(provider: string, model: string): string {
  const left = provider.trim()
  const right = model.trim()
  if (!left) return right
  if (!right) return left
  return `${left}/${right}`
}

/**
 * Parse a `provider/model` key against registered providers, supporting model IDs containing slashes.
 * @param modelKey - Combined `provider/model` key.
 * @param registeredProviders - Optional registered provider IDs for longest-prefix matching.
 * @returns Parsed `{ provider, model }` pair, or `undefined` when invalid.
 */
export function parseChatModelKey(
  modelKey: string,
  registeredProviders: readonly string[] = [],
): { readonly provider: string; readonly model: string } | undefined {
  const trimmed = modelKey.trim()
  if (!trimmed) return undefined
  const sorted = [...registeredProviders]
    .map(item => item.trim())
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
  for (const candidate of sorted) {
    const prefix = `${candidate}/`
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
      const rest = trimmed.slice(prefix.length).trim()
      if (rest) return { provider: candidate, model: rest }
    }
  }
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined
  const provider = trimmed.slice(0, slash).trim()
  const model = trimmed.slice(slash + 1).trim()
  if (!provider || !model) return undefined
  return { provider, model }
}

/**
 * Match a BYOK connection model against the built-in catalog by vendor, upstream name or endpoint hostname.
 * @param record - Connection record describing the BYOK upstream and endpoint.
 * @param model - Wire model identifier listed on the connection.
 * @returns Matching built-in catalog model descriptor, or `undefined` when uncatalogued.
 */
export function findBuiltInChatModelForConnection(
  record: Pick<ConnectionRecord, 'upstream' | 'baseUrl' | 'vendor'>,
  model: string,
): Model<Api> | undefined {
  const { modelsByProvider, providersByHostname } = getBuiltInCatalogIndex()
  const vendorCatalog = findConnectionVendor(record.vendor)?.offers.llm?.chatCatalog
  const vendorModel = vendorCatalog === undefined ? undefined : modelsByProvider.get(vendorCatalog)?.get(model)
  if (vendorModel) return vendorModel
  const rawUpstream = record.upstream.trim().toLowerCase()
  const upstreamProvider = BUILTIN_UPSTREAM_ALIASES[rawUpstream] ?? rawUpstream
  if (modelsByProvider.has(upstreamProvider)) {
    const matched = modelsByProvider.get(upstreamProvider)?.get(model)
    if (matched) return matched
  }
  const hostname = URL.parse(record.baseUrl)?.hostname.toLowerCase()
  if (hostname) {
    for (const candidateProvider of providersByHostname.get(hostname) ?? []) {
      const matched = modelsByProvider.get(candidateProvider)?.get(model)
      if (matched) return matched
    }
  }
  return undefined
}

/**
 * Look up a built-in catalog model descriptor for one provider route and model ID.
 * @param provider - Active provider route identifier.
 * @param model - Active model identifier.
 * @param byokConnections - Optional registered LLM connection records for `hua-<id>` routes.
 * @returns Built-in catalog model descriptor, or `undefined` when not found.
 */
export function findBuiltInChatModel(
  provider: string,
  model: string,
  byokConnections: readonly ConnectionRecord[] = [],
): Model<Api> | undefined {
  const { modelsByProvider } = getBuiltInCatalogIndex()
  if (modelsByProvider.has(provider)) {
    return modelsByProvider.get(provider)?.get(model)
  }
  const aliased = BUILTIN_UPSTREAM_ALIASES[provider]
  if (aliased && modelsByProvider.has(aliased)) {
    return modelsByProvider.get(aliased)?.get(model)
  }
  if (provider.startsWith('hua-')) {
    const connection = byokConnections.find(item => item.kind === 'llm' && `hua-${item.id}` === provider)
    if (connection) return findBuiltInChatModelForConnection(connection, model)
  }
  return undefined
}

/**
 * Extract built-in USD per-million-token pricing from a catalog model, treating zero rates (`NO_COST`) as unknown.
 * @param catalogModel - Built-in catalog model descriptor.
 * @param maxInputTokens - Optional per-call input ceiling used to select applicable tiered rates.
 * @returns Validated non-zero built-in rates, or `undefined` when unknown or zero.
 */
export function extractBuiltInCatalogPrice(
  catalogModel: Model<Api> | undefined,
  maxInputTokens?: number,
): LlmModelPriceRates | undefined {
  const cost = catalogModel?.cost
  if (!cost) return undefined
  let { input, output, cacheRead, cacheWrite } = cost
  if ([input, output, cacheRead, cacheWrite].some(rate => !Number.isFinite(rate) || rate < 0)) {
    return undefined
  }
  // Built-in catalog zero prices (such as NO_COST) indicate missing pricing facts, never free inference.
  if ((input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) || input === 0 || output === 0) {
    return undefined
  }
  if (cost.tiers?.length && maxInputTokens !== undefined) {
    for (const tier of cost.tiers) {
      if (maxInputTokens <= tier.inputTokensAbove) continue
      if ([tier.input, tier.output, tier.cacheRead, tier.cacheWrite].some(rate => !Number.isFinite(rate) || rate < 0)) {
        return undefined
      }
      input = Math.max(input, tier.input)
      output = Math.max(output, tier.output)
      cacheRead = Math.max(cacheRead, tier.cacheRead)
      cacheWrite = Math.max(cacheWrite, tier.cacheWrite)
    }
  }
  return { currency: 'USD', input, output, cacheRead, cacheWrite }
}

function rowToPriceRecord(row: SqliteRow): LlmModelPriceRecord {
  const provider = NonEmptyIdSchema.parse(row.provider)
  const model = NonEmptyIdSchema.parse(row.model)
  const currency = z.enum(['CNY', 'USD']).parse(row.currency)
  const input = RateSchema.parse(Number(row.input_per_million))
  const output = RateSchema.parse(Number(row.output_per_million))
  const cacheRead = RateSchema.parse(Number(row.cache_read_per_million))
  const cacheWrite = RateSchema.parse(Number(row.cache_write_per_million))
  const updatedAt = z.number().int().nonnegative().parse(Number(row.updated_at))
  return {
    provider,
    model,
    modelKey: formatChatModelKey(provider, model),
    currency,
    input,
    output,
    cacheRead,
    cacheWrite,
    updatedAt,
  }
}

/** Local SQLite repository for user-configured chat model pricing overrides. */
export class LlmModelPriceStore {
  readonly #db: Pick<HuaDb, 'read' | 'transaction'>
  readonly #connections: () => readonly ConnectionRecord[]

  constructor(
    db: Pick<HuaDb, 'read' | 'transaction'>,
    connections: () => readonly ConnectionRecord[] = () => [],
  ) {
    this.#db = db
    this.#connections = connections
  }

  /** List all user-saved chat model price overrides ordered by provider and model. */
  list(): readonly LlmModelPriceRecord[] {
    return this.#db.read(session => session.all(
      `SELECT provider, model, currency, input_per_million, output_per_million,
              cache_read_per_million, cache_write_per_million, updated_at
         FROM hua_llm_model_prices
        ORDER BY provider ASC, model ASC`,
    )).map(rowToPriceRecord)
  }

  /** Read the user override, built-in catalog price, and effective price for one chat model. */
  get(providerInput: string, modelInput: string): LlmModelPriceView {
    const provider = NonEmptyIdSchema.parse(providerInput)
    const model = NonEmptyIdSchema.parse(modelInput)
    const modelKey = formatChatModelKey(provider, model)
    const row = this.#db.read(session => session.get(
      `SELECT provider, model, currency, input_per_million, output_per_million,
              cache_read_per_million, cache_write_per_million, updated_at
         FROM hua_llm_model_prices
        WHERE provider = ? AND model = ?`,
      [provider, model],
    ))
    const user = row ? rowToPriceRecord(row) : undefined
    const builtin = extractBuiltInCatalogPrice(findBuiltInChatModel(provider, model, this.#connections()))
    const effective = user
      ? {
        currency: user.currency,
        input: user.input,
        output: user.output,
        cacheRead: user.cacheRead,
        cacheWrite: user.cacheWrite,
        source: 'user' as const,
      }
      : builtin
        ? { ...builtin, source: 'builtin' as const }
        : undefined
    return {
      provider,
      model,
      modelKey,
      ...(effective === undefined ? {} : { effective }),
      ...(user === undefined ? {} : { user }),
      ...(builtin === undefined ? {} : { builtin }),
    }
  }

  /** Create or update a user-configured chat model price override. */
  save(raw: LlmModelPriceInput): LlmModelPriceView {
    const parsed = LlmModelPriceInputSchema.parse(raw)
    const cacheRead = parsed.cacheRead ?? parsed.input
    const cacheWrite = parsed.cacheWrite ?? parsed.input
    const now = Date.now()
    this.#db.transaction(session => {
      session.run(
        `INSERT INTO hua_llm_model_prices (
           id, provider, model, currency, input_per_million, output_per_million,
           cache_read_per_million, cache_write_per_million, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, model) DO UPDATE SET
           currency = excluded.currency,
           input_per_million = excluded.input_per_million,
           output_per_million = excluded.output_per_million,
           cache_read_per_million = excluded.cache_read_per_million,
           cache_write_per_million = excluded.cache_write_per_million,
           updated_at = excluded.updated_at`,
        [
          uuidv7(), parsed.provider, parsed.model, parsed.currency,
          parsed.input, parsed.output, cacheRead, cacheWrite, now, now,
        ],
      )
    })
    return this.get(parsed.provider, parsed.model)
  }

  /** Remove a user-configured chat model price override and return the resulting effective view. */
  remove(providerInput: string, modelInput: string): LlmModelPriceView {
    const provider = NonEmptyIdSchema.parse(providerInput)
    const model = NonEmptyIdSchema.parse(modelInput)
    this.#db.transaction(session => {
      session.run('DELETE FROM hua_llm_model_prices WHERE provider = ? AND model = ?', [provider, model])
    })
    return this.get(provider, model)
  }
}

interface ModelInfoCacheEntry {
  readonly cache: Map<string, LlmResolvedModelInfo>
  generation: number
}

const modelInfoCaches = new WeakMap<object, ModelInfoCacheEntry>()

function getModelInfoCache(ctx: Context): ModelInfoCacheEntry | undefined {
  const traced = ctx.get('llm')
  if (!traced) return undefined
  // `ctx.get` returns a new tracing proxy per call, so the cache is keyed by the service behind it.
  const llm = (traced as typeof traced & { [symbols.original]?: object })[symbols.original] ?? traced
  let entry = modelInfoCaches.get(llm)
  if (!entry) {
    entry = { cache: new Map(), generation: 0 }
    modelInfoCaches.set(llm, entry)
  }
  return entry
}

/**
 * Bind `llm/adapters-updated` and `llm/models-updated` listeners to invalidate cached model metadata on topology changes.
 * Never calls `listModels` eagerly so Host startup and route updates do not read keychain credentials.
 * User-priced models are re-resolved after each invalidation, so a synchronous quote does not depend on an earlier call.
 * @param ctx - Cordis context providing `llm`.
 * @param userPriced - Saved user prices naming the models to keep resolved.
 * @returns Cleanup disposer releasing listeners and cached entries.
 */
export function bindLlmModelInfoCache(
  ctx: Context,
  userPriced: () => readonly { readonly provider: string; readonly model: string }[] = () => [],
): () => void {
  const entry = getModelInfoCache(ctx)
  if (!entry) return () => {}

  const warmUserPriced = (): void => {
    for (const { provider, model } of userPriced()) warmChatModelInfo(ctx, provider, model)
  }

  const clearAll = (): void => {
    entry.generation += 1
    entry.cache.clear()
    warmUserPriced()
  }

  const clearProvider = (provider: string): void => {
    entry.generation += 1
    for (const key of [...entry.cache.keys()]) {
      if (key.startsWith(`${provider}/`)) entry.cache.delete(key)
    }
    // A generation change also discards warm requests still in flight for other providers.
    warmUserPriced()
  }

  const offAdapters = ctx.on('llm/adapters-updated', clearAll)
  const offModels = ctx.on('llm/models-updated', clearProvider)
  warmUserPriced()
  return () => {
    offAdapters()
    offModels()
    entry.cache.clear()
  }
}

/**
 * Resolve a model's metadata in the background for {@link resolveChatModelRouteSync}.
 * A provider that is not registered yet is skipped; a later `llm/adapters-updated` resolves it.
 * @param ctx - Host Cordis context; `llm` may be absent.
 * @param provider - Model provider id.
 * @param model - Model id.
 */
export function warmChatModelInfo(ctx: Context, provider: string, model: string): void {
  const llm = ctx.get('llm')
  const cacheEntry = getModelInfoCache(ctx)
  if (!llm || !cacheEntry) return
  const expectedGeneration = cacheEntry.generation
  const key = formatChatModelKey(provider, model)
  void llm.resolveModelInfo(provider, model).then(
    resolved => {
      if (cacheEntry.generation === expectedGeneration) cacheEntry.cache.set(key, resolved)
    },
    () => {
      // Unserviceable routes fail loud on the caller's explicit resolution path.
    },
  )
}

function readByokLlmConnections(ctx: Context): readonly ConnectionRecord[] {
  const connections = ctx.get('connections') as { list?: (kind?: 'llm') => readonly ConnectionRecord[] } | undefined
  return typeof connections?.list === 'function' ? connections.list('llm') : []
}

function readUserModelPrice(ctx: Context, provider: string, model: string): LlmModelPriceRecord | undefined {
  const connections = ctx.get('connections') as { getModelPrice?: (p: string, m: string) => LlmModelPriceView } | undefined
  if (typeof connections?.getModelPrice !== 'function') return undefined
  return connections.getModelPrice(provider, model).user
}

/**
 * Resolve the current live per-million-token price for a chat model (user override -> built-in catalog).
 * @param ctx - Host Cordis context.
 * @param provider - Provider route identifier.
 * @param model - Model identifier.
 * @param maxInputTokens - Optional per-call input ceiling for tiered built-in prices.
 * @returns Effective rates and their origin (`user` or `builtin`), or `undefined` when unknown.
 */
export function resolveLiveChatModelPrice(
  ctx: Context,
  provider: string,
  model: string,
  maxInputTokens?: number,
): { readonly price: LlmModelPriceRates; readonly source: 'user' | 'builtin' } | undefined {
  const trimmedProvider = provider.trim()
  const trimmedModel = model.trim()
  if (!trimmedProvider || !trimmedModel) return undefined
  const user = readUserModelPrice(ctx, trimmedProvider, trimmedModel)
  if (user) {
    return {
      price: {
        currency: user.currency,
        input: user.input,
        output: user.output,
        cacheRead: user.cacheRead,
        cacheWrite: user.cacheWrite,
      },
      source: 'user',
    }
  }
  const catalogModel = findBuiltInChatModel(trimmedProvider, trimmedModel, readByokLlmConnections(ctx))
  const builtin = extractBuiltInCatalogPrice(catalogModel, maxInputTokens)
  if (!builtin) return undefined
  return { price: builtin, source: 'builtin' }
}

type ChatModelRuntime = Omit<ResolvedChatModelRoute, 'price' | 'priceSource'>

function withPrice(ctx: Context, runtime: ChatModelRuntime): ResolvedChatModelRoute {
  const { provider, model, limits } = runtime
  const rates = resolveLiveChatModelPrice(ctx, provider, model, limits.maxInputTokens)
  if (!rates) throw new LlmModelPricingError('HUA_LLM_PRICE_UNAVAILABLE', provider, model)
  return { ...runtime, price: rates.price, priceSource: rates.source }
}

function buildChatModelRuntime(
  ctx: Context,
  provider: string,
  model: string,
  info: LlmResolvedModelInfo,
  defaults: ChatModelLimitDefaults,
): ChatModelRuntime {
  const byokConnections = readByokLlmConnections(ctx)
  const catalogModel = findBuiltInChatModel(provider, model, byokConnections)
  const isByokRoute = provider.startsWith('hua-')
    && byokConnections.some(item => item.enabled && item.kind === 'llm' && `hua-${item.id}` === provider)

  const contextWindow = info.context?.contextWindow
  if (contextWindow === undefined || !Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
    throw new LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE', provider, model)
  }
  const modelMaxOutputTokens = info.defaultMaxTokens
    ?? catalogModel?.maxTokens
    ?? (isByokRoute ? DEFAULT_BYOK_MODEL_MAX_TOKENS : undefined)
  if (modelMaxOutputTokens === undefined || !Number.isSafeInteger(modelMaxOutputTokens) || modelMaxOutputTokens <= 0) {
    throw new LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE', provider, model)
  }
  if (!Number.isSafeInteger(defaults.maxOutputTokens) || defaults.maxOutputTokens <= 0) {
    throw new LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE', provider, model)
  }
  const maxOutputTokens = Math.min(defaults.maxOutputTokens, modelMaxOutputTokens)
  if (contextWindow <= maxOutputTokens) {
    throw new LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE', provider, model)
  }
  const availableInputTokens = contextWindow - maxOutputTokens
  const maxInputTokens = defaults.maxInputTokens === undefined
    ? availableInputTokens
    : Math.min(defaults.maxInputTokens, availableInputTokens)
  if (!Number.isSafeInteger(maxInputTokens) || maxInputTokens <= 0) {
    throw new LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE', provider, model)
  }

  return {
    provider,
    model,
    modelKey: formatChatModelKey(provider, model),
    info,
    vision: info.inputModalities?.includes('image') === true,
    limits: {
      contextWindow,
      modelMaxOutputTokens,
      maxInputTokens,
      maxOutputTokens,
    },
  }
}

/**
 * Resolve exact pricing, vision capability, and token limits for the active chat model via `ctx.llm.resolveModelInfo`.
 * @param ctx - Host Cordis context.
 * @param selection - Selected `{ provider, model }` route.
 * @param defaults - Validated plugin Config budget ceilings.
 * @param signal - Optional cancellation signal.
 * @returns Resolved model info, effective price, vision capability, and token limits.
 */
export async function resolveChatModelRoute(
  ctx: Context,
  selection: { readonly provider?: string; readonly model?: string } | undefined,
  defaults: ChatModelLimitDefaults,
  signal?: AbortSignal,
): Promise<ResolvedChatModelRoute> {
  return withPrice(ctx, await resolveChatModelRuntime(ctx, selection, defaults, signal))
}

/**
 * Resolve model capabilities and limits for calls that do not require a quote.
 * @param ctx - Host context.
 * @param selection - Active conversation model.
 * @param defaults - Configured token ceilings.
 * @param signal - Cancellation signal.
 * @returns Validated route without a pricing requirement.
 */
export async function resolveChatModelRuntime(
  ctx: Context,
  selection: { readonly provider?: string; readonly model?: string } | undefined,
  defaults: ChatModelLimitDefaults,
  signal?: AbortSignal,
): Promise<ChatModelRuntime> {
  const provider = selection?.provider?.trim() ?? ''
  const model = selection?.model?.trim() ?? ''
  if (!provider || !model) {
    throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model)
  }
  const llm = ctx.get('llm')
  if (!llm) {
    throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model)
  }
  let info: LlmResolvedModelInfo
  try {
    info = await llm.resolveModelInfo(provider, model, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model, { cause: error })
  }
  getModelInfoCache(ctx)?.cache.set(formatChatModelKey(provider, model), info)
  return buildChatModelRuntime(ctx, provider, model, info, defaults)
}

/**
 * Synchronously resolve pricing and limits using warmed `LlmResolvedModelInfo` metadata or registered catalog routes.
 * @param ctx - Host Cordis context.
 * @param selection - Selected `{ provider, model }` route.
 * @param defaults - Validated plugin Config budget ceilings.
 * @returns Resolved model info, effective price, vision capability, and token limits.
 */
export function resolveChatModelRouteSync(
  ctx: Context,
  selection: { readonly provider?: string; readonly model?: string } | undefined,
  defaults: ChatModelLimitDefaults,
): ResolvedChatModelRoute {
  return withPrice(ctx, resolveChatModelRuntimeSync(ctx, selection, defaults))
}

/**
 * @param ctx - 提供模型能力缓存的 Host。
 * @param selection - 当前会话选择的模型。
 * @param defaults - 链路的输入和输出上限。
 * @returns 已解析的模型能力与 token 上限，价格由调用方单独读取。
 */
export function resolveChatModelRuntimeSync(
  ctx: Context,
  selection: { readonly provider?: string; readonly model?: string } | undefined,
  defaults: ChatModelLimitDefaults,
): ChatModelRuntime {
  const provider = selection?.provider?.trim() ?? ''
  const model = selection?.model?.trim() ?? ''
  if (!provider || !model) {
    throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model)
  }
  const llm = ctx.get('llm')
  if (!llm) {
    throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model)
  }
  const key = formatChatModelKey(provider, model)
  const cacheEntry = getModelInfoCache(ctx)
  let info = cacheEntry?.cache.get(key)
  if (!info) {
    const isRegisteredProvider = llm.listProviders().some(item => item.id === provider)
    if (!isRegisteredProvider) {
      throw new LlmModelPricingError('HUA_LLM_MODEL_UNAVAILABLE', provider, model)
    }
    const byokConnections = readByokLlmConnections(ctx)
    const catalogModel = findBuiltInChatModel(provider, model, byokConnections)
    const byok = byokConnections.find(item => item.enabled && item.kind === 'llm' && `hua-${item.id}` === provider && connectionServes(item, model))
    if (catalogModel) {
      info = {
        provider,
        id: model,
        name: catalogModel.name,
        inputModalities: [...catalogModel.input],
        context: { contextWindow: catalogModel.contextWindow },
      }
    } else if (byok) {
      info = {
        provider,
        id: model,
        name: model,
        inputModalities: byok.visionModels?.includes(model) ? ['text', 'image'] : ['text'],
        context: { contextWindow: 1_000_000 },
      }
    } else {
      warmChatModelInfo(ctx, provider, model)
      // Limits are still unknown, but a model without any price is reported as such so the user can set one.
      const unpriced = !resolveLiveChatModelPrice(ctx, provider, model)
      throw new LlmModelPricingError(unpriced ? 'HUA_LLM_PRICE_UNAVAILABLE' : 'HUA_LLM_MODEL_UNAVAILABLE', provider, model)
    }
    warmChatModelInfo(ctx, provider, model)
  }
  return buildChatModelRuntime(ctx, provider, model, info, defaults)
}

/**
 * List currently known vision-capable `provider/model` keys for synchronous selector surfaces.
 * @param ctx - Host Cordis context.
 * @param selected - Optional active session model selection placed first when vision-capable.
 * @returns Deduplicated `provider/model` identifiers supporting image input.
 */
export function listVisionChatModels(
  ctx: Context,
  selected?: { readonly provider?: string; readonly model?: string },
): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const add = (key: string): void => {
    if (!key || seen.has(key)) return
    seen.add(key)
    result.push(key)
  }

  const llm = ctx.get('llm')
  const registeredProviders = new Set(llm?.listProviders().map(item => item.id) ?? [])
  const cache = getModelInfoCache(ctx)?.cache
  const byokConnections = readByokLlmConnections(ctx)

  const supportsVision = (provider: string, model: string): boolean => {
    if (!registeredProviders.has(provider)) return false
    const cached = cache?.get(formatChatModelKey(provider, model))
    if (cached) return cached.inputModalities?.includes('image') === true
    const catalog = findBuiltInChatModel(provider, model, byokConnections)
    return catalog?.input.includes('image') ?? byokConnections.some(record =>
      record.enabled && provider === `hua-${record.id}` && record.visionModels?.includes(model))
  }

  const selectedProvider = selected?.provider?.trim() ?? ''
  const selectedModel = selected?.model?.trim() ?? ''
  if (selectedProvider && selectedModel && supportsVision(selectedProvider, selectedModel)) {
    add(formatChatModelKey(selectedProvider, selectedModel))
  }

  if (cache) {
    for (const [key, info] of cache.entries()) {
      if (registeredProviders.has(info.provider) && info.inputModalities?.includes('image')) {
        add(key)
      }
    }
  }

  for (const record of byokConnections) {
    if (!record.enabled || record.kind !== 'llm') continue
    const provider = `hua-${record.id}`
    if (!registeredProviders.has(provider)) continue
    for (const model of chatConnectionModels(record)) {
      if (supportsVision(provider, model)) add(formatChatModelKey(provider, model))
    }
  }

  return result
}

/** Catalogs are long, so the rows a user acts on sort ahead of built-in prices. */
function priceRank(entry: ChatModelPriceEntry): number {
  if (!entry.effective) return 0
  return entry.effective.source === 'user' ? 1 : 2
}

/**
 * List the price view of every chat model the settings page can edit: the models of each registered LLM
 * provider, followed by saved user prices whose model is no longer listed (so they stay removable).
 * A provider whose catalog request fails contributes its BYOK connection models only.
 * @param ctx - Host Cordis context; `llm` may be absent.
 * @param prices - User price reader, normally `ctx.connections`.
 * @param connections - LLM connection records naming the `hua-<id>` BYOK providers.
 * @returns Models without a price first, then user-priced, then built-in; each group ordered by provider name
 * then model ID.
 */
export async function listChatModelPrices(
  ctx: Context,
  prices: {
    readonly listModelPrices: () => readonly LlmModelPriceRecord[]
    readonly getModelPrice: (provider: string, model: string) => LlmModelPriceView
  },
  connections: readonly ConnectionRecord[],
): Promise<readonly ChatModelPriceEntry[]> {
  const llm = ctx.get('llm')
  const byok = new Map(connections.filter(item => item.kind === 'llm').map(item => [`hua-${item.id}`, item]))
  const entries = new Map<string, ChatModelPriceEntry>()
  const names = new Map<string, string>([...byok].map(([provider, record]) => [provider, record.upstream]))
  const add = (provider: string, model: string): void => {
    const view = prices.getModelPrice(provider, model)
    entries.set(view.modelKey, { ...view, providerName: names.get(provider) ?? provider })
  }
  await Promise.all((llm?.listProviders() ?? []).map(async provider => {
    names.set(provider.id, provider.name)
    let models: readonly string[]
    try {
      models = (await llm?.listModels(provider.id) ?? []).map(item => item.id)
    } catch (_catalogUnavailable) {
      // _catalogUnavailable: one unreachable provider must not hide the other providers' prices.
      const record = byok.get(provider.id)
      models = record ? chatConnectionModels(record) : []
    }
    for (const model of models) add(provider.id, model)
  }))
  for (const record of prices.listModelPrices()) {
    if (!entries.has(record.modelKey)) add(record.provider, record.model)
  }
  return [...entries.values()].sort((left, right) => priceRank(left) - priceRank(right)
    || left.providerName.localeCompare(right.providerName) || left.model.localeCompare(right.model))
}
