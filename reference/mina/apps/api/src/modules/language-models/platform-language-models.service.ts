/**
 * The language models people on the platform's AI may choose (docs/design/language-models): the
 * administrator's defaults, plus every enabled catalogue model offered to the platform, each with
 * what it costs in credits per 1,000 tokens — input and output apart when the pricing sets them
 * apart. A conversation or script may only switch to one of these; on a person's own key any
 * model goes, since their provider bills them.
 */
import type { SystemProviderConfig } from '@mina/contracts/modules/admin'
import type { PlatformLanguageModel, PlatformLanguageModelPrice, PlatformLanguageModelsResponse } from '@mina/contracts/modules/language-models'
import type { PricingEstimate, PricingEstimateRequest } from '@mina/contracts/modules/pricing'

import { HttpError } from '../../lib/http/http-error'
import type { LanguageModelCatalog } from './language-models.service'

const PER = 1_000

export interface PlatformLanguageModelsDeps {
  catalogue: LanguageModelCatalog
  settings: { resolve(provider: 'llm'): Promise<SystemProviderConfig> }
  pricing: { estimate(input: PricingEstimateRequest): Promise<PricingEstimate> }
  /** Whose AI the account uses for language: the platform's (`system`) or its own keys (`user`). */
  source(accountId: string): Promise<'system' | 'user'>
  /**
   * Which models a platform channel can send. A model no channel serves is left out of the offer:
   * choosing it would quietly fall back to the default. Everything is served when absent.
   */
  served?(config: SystemProviderConfig): Promise<(model: string) => boolean>
}

export const languageModelNotOffered = () => new HttpError(422, 'LANGUAGE_MODEL_NOT_OFFERED', {
  fallbackMessage: 'This model is not offered on the platform’s AI.', messageKey: 'api_error_language_model_not_offered',
})

export class PlatformLanguageModelsService {
  constructor(private readonly deps: PlatformLanguageModelsDeps) {}

  async offer(): Promise<PlatformLanguageModelsResponse> {
    const [config, catalogue] = await Promise.all([this.deps.settings.resolve('llm'), this.deps.catalogue.catalog()])
    const served = await this.deps.served?.(config).catch(() => undefined) ?? (() => true)
    const canvas = config.chatModel || config.mainModel || undefined
    const script = config.mainModel || undefined
    const opened = catalogue.filter(model => model.enabled && model.platform && served(model.id)).map(model => model.id)
    const ids = [...new Set([canvas, script, config.fastModel, config.judgeModel, ...Object.values(config.accountModelDefaults ?? {}), ...opened].filter((id): id is string => Boolean(id) && served(id!)))]
    const items = await Promise.all(ids.map(async (id): Promise<PlatformLanguageModel> => {
      const entry = catalogue.find(model => model.id === id)
      const price = await this.price(config.providerName, id)
      return {
        id,
        ...(entry?.displayName ? { displayName: entry.displayName } : {}),
        ...(entry?.vendor ? { vendor: entry.vendor } : {}),
        ...(entry?.pick ? { pick: entry.pick } : {}),
        ...(entry?.vision !== undefined ? { vision: entry.vision } : {}),
        ...(entry?.video !== undefined ? { video: entry.video } : {}),
        ...(entry?.audio !== undefined ? { audio: entry.audio } : {}),
        ...(entry?.note ? { note: entry.note } : {}),
        ...(price ? { price } : {}),
      }
    }))
    return { defaults: { ...(canvas ? { canvas } : {}), ...(script ? { script } : {}) }, items }
  }

  /** Refuses a model the account may not switch to: on the platform's AI, one it does not offer or price. */
  async assertSelectable(accountId: string, model: string): Promise<void> {
    if (await this.deps.source(accountId) === 'user') return
    const offered = (await this.offer()).items.find(item => item.id === model)
    if (!offered?.price) throw languageModelNotOffered()
  }

  /** Credits per 1,000 tokens; a model without a price of its own pays the platform's default. */
  private async price(provider: string, model: string): Promise<PlatformLanguageModelPrice | undefined> {
    const rate = (pricingKey: 'input' | 'output') => this.deps.pricing.estimate({
      taskKind: 'ai_chat', provider, model, pricingKey, billingMetric: 'token', usageAmount: PER,
    }).then(estimate => estimate.estimatedCost, () => undefined)
    const [input, output] = await Promise.all([rate('input'), rate('output')])
    return input !== undefined && output !== undefined ? { input, output } : undefined
  }
}
