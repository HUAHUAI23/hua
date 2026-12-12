/**
 * The language-model catalogue (docs/design/language-models): what administrators keep, what every
 * model picker lists, and the names routing sends to each relay. Built-in models are written on
 * first use; the routing view is cached briefly, so a request never waits on the database for a
 * name, and an edit reaches every replica within the cache's life.
 */
import {
  CreateLanguageModelSchema,
  UpdateLanguageModelSchema,
  type CreateLanguageModel,
  type LanguageModelEntry,
  type UpdateLanguageModel,
} from '@mina/contracts/modules/language-models'
import { AI_UPSTREAM_DEFINITIONS, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { languageModelSeeds } from './language-model-seeds'
import type { LanguageModelsRepository, StoredLanguageModel } from './language-models.repository'

/** What routing and the relay defaults read: the whole catalogue, disabled models included. */
export interface LanguageModelCatalog {
  catalog(): Promise<readonly LanguageModelEntry[]>
}

const CACHE_MS = 30_000
const POSITION_STEP = 10

const languageModelError = {
  notFound: () => new HttpError(404, 'LANGUAGE_MODEL_NOT_FOUND', { fallbackMessage: 'No such language model.', messageKey: 'api_error_language_model_not_found' }),
  exists: () => new HttpError(409, 'LANGUAGE_MODEL_EXISTS', { fallbackMessage: 'This model is already in the catalogue.', messageKey: 'api_error_language_model_exists' }),
  builtin: () => new HttpError(409, 'LANGUAGE_MODEL_BUILTIN', { fallbackMessage: 'A built-in model can be disabled but not deleted.', messageKey: 'api_error_language_model_builtin' }),
  invalid: (fallbackMessage: string) => new HttpError(400, 'LANGUAGE_MODEL_INVALID', { fallbackMessage, messageKey: 'api_error_language_model_invalid' }),
}

const isRelay = (upstream: AiUpstream): boolean => AI_UPSTREAM_DEFINITIONS[upstream].kind === 'relay'

/** A relay's name or default only makes sense for a relay; a default must be a model it offers. */
const checkRow = (row: StoredLanguageModel): void => {
  for (const upstream of [...Object.keys(row.relayNames) as AiUpstream[], ...row.defaultFor]) {
    if (!isRelay(upstream)) throw languageModelError.invalid(`${upstream} is not a relay.`)
  }
  for (const upstream of row.defaultFor) {
    if (!row.enabled) throw languageModelError.invalid('A disabled model cannot be a default.')
    if (row.relayNames[upstream] === null) throw languageModelError.invalid(`${upstream} does not offer this model.`)
  }
}

export class LanguageModelsService implements LanguageModelCatalog {
  #seeded: Promise<void> | undefined
  #cache: { at: number; models: Promise<LanguageModelEntry[]> } | undefined

  constructor(
    private readonly repository: LanguageModelsRepository,
    private readonly options: { cacheMs?: number; now?: () => number } = {},
  ) {}

  /** Cached: routing reads it on every call. */
  async catalog(): Promise<readonly LanguageModelEntry[]> {
    const now = (this.options.now ?? Date.now)()
    if (!this.#cache || now - this.#cache.at > (this.options.cacheMs ?? CACHE_MS)) {
      const models = this.load()
      this.#cache = { at: now, models }
      models.catch(() => { if (this.#cache?.models === models) this.#cache = undefined })
    }
    return this.#cache.models
  }

  /** Every model, for administrators. */
  async list(): Promise<LanguageModelEntry[]> {
    return this.load()
  }

  /** The models people may pick, in the administrators' order. */
  async listEnabled(): Promise<LanguageModelEntry[]> {
    return (await this.catalog()).filter(model => model.enabled)
  }

  async create(actor: AuthActor, raw: CreateLanguageModel): Promise<LanguageModelEntry> {
    const input = CreateLanguageModelSchema.parse(raw)
    const models = await this.load()
    if (models.some(model => model.id === input.id)) throw languageModelError.exists()
    const row: StoredLanguageModel = { ...input, origin: 'custom', position: Math.max(0, ...models.map(model => model.position)) + POSITION_STEP }
    checkRow(row)
    if (!(await this.repository.create(row, actor.userId))) throw languageModelError.exists()
    await this.moveDefaults(actor, row, models)
    return this.require(row.id)
  }

  async update(actor: AuthActor, id: string, raw: UpdateLanguageModel): Promise<LanguageModelEntry> {
    const input = UpdateLanguageModelSchema.parse(raw)
    const models = await this.load()
    const current = models.find(model => model.id === id)
    if (!current) throw languageModelError.notFound()
    const row: StoredLanguageModel = { id, ...input, origin: current.origin, position: current.position }
    checkRow(row)
    await this.repository.save([row, ...this.othersLosing(row, models)], actor.userId, 'language_models.update')
    return this.require(id)
  }

  async delete(actor: AuthActor, id: string): Promise<void> {
    const current = (await this.load()).find(model => model.id === id)
    if (!current) throw languageModelError.notFound()
    if (current.origin === 'builtin') throw languageModelError.builtin()
    await this.repository.delete(id, actor.userId)
    this.#cache = undefined
  }

  /** The given ids first, in this order; any left out keep their order after them. */
  async reorder(actor: AuthActor, ids: readonly string[]): Promise<LanguageModelEntry[]> {
    const models = await this.load()
    const known = new Set(models.map(model => model.id))
    if (ids.some(id => !known.has(id))) throw languageModelError.notFound()
    const ordered = [...ids.map(id => models.find(model => model.id === id)!), ...models.filter(model => !ids.includes(model.id))]
    const changed = ordered.flatMap((model, index) => model.position === (index + 1) * POSITION_STEP ? [] : [{ ...strip(model), position: (index + 1) * POSITION_STEP }])
    if (changed.length) await this.repository.save(changed, actor.userId, 'language_models.reorder')
    return this.load()
  }

  /** Reads the catalogue, writing the built-in models the first time. */
  private async load(): Promise<LanguageModelEntry[]> {
    this.#seeded ??= this.repository.insertMissing(languageModelSeeds.map((seed, index): StoredLanguageModel => {
      const input = CreateLanguageModelSchema.parse(seed)
      return { ...input, origin: 'builtin', position: (index + 1) * POSITION_STEP }
    })).catch((error: unknown) => { this.#seeded = undefined; throw error })
    await this.#seeded
    return this.repository.list()
  }

  private async require(id: string): Promise<LanguageModelEntry> {
    this.#cache = undefined
    const model = (await this.load()).find(item => item.id === id)
    if (!model) throw languageModelError.notFound()
    return model
  }

  /** A relay has one default: naming a new one takes it from the model that had it. */
  private othersLosing(row: StoredLanguageModel, models: readonly LanguageModelEntry[]): StoredLanguageModel[] {
    return models.flatMap(model => model.id !== row.id && model.defaultFor.some(upstream => row.defaultFor.includes(upstream))
      ? [{ ...strip(model), defaultFor: model.defaultFor.filter(upstream => !row.defaultFor.includes(upstream)) }] : [])
  }

  private async moveDefaults(actor: AuthActor, row: StoredLanguageModel, models: readonly LanguageModelEntry[]): Promise<void> {
    const losing = this.othersLosing(row, models)
    if (losing.length) await this.repository.save(losing, actor.userId, 'language_models.update')
  }
}

const strip = ({ updatedAt: _updatedAt, ...model }: LanguageModelEntry): StoredLanguageModel => model
