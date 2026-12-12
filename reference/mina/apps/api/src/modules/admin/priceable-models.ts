import type { SystemModelOption } from '@mina/contracts/modules/admin'

import { PRICING_DEFAULT_MODEL } from '../pricing/pricing.repository'
import { LLM_TOKEN_TIERS } from '../pricing/token-charge'
import { specDisplayName } from '../tasks/models/model-catalog.service'
import type { ModelRegistry } from '../tasks/models/model-registry'
import type { PriceableModel, PriceableModelSource } from './admin-pricing.service'

/**
 * What the platform's own language model is billed as. The provider name has to
 * come from the resolved configuration rather than a constant: the LLM trace
 * services charge under `providerName`, and an administrator who renames the
 * platform provider renames the pricing dimension with it.
 */
export interface LlmPricingSource {
  /** Model ids saved in the platform model catalogue, plus the configured tiers. */
  listModelIds(): Promise<string[]>
  resolveProviderName(): Promise<string>
  /** The language-model catalogue's names for its models, so a price is set on a name a person knows. */
  displayNames?(): Promise<ReadonlyMap<string, string>>
}

/**
 * Every model the pricing console can put a price on, gathered from the places
 * that decide what the runtime will actually charge: the provider adapters for
 * image and video, and the resolved LLM configuration for chat tokens.
 */
export class PlatformPriceableModelSource implements PriceableModelSource {
  constructor(
    private readonly registry: ModelRegistry,
    private readonly llm?: LlmPricingSource,
    private readonly additional?: PriceableModelSource,
  ) {}

  async listPriceableModels(): Promise<PriceableModel[]> {
    const media = this.registry.list().map((spec): PriceableModel => ({
      billingMetric: spec.pricingProfile.billingMetric,
      displayName: specDisplayName(spec),
      model: spec.key.model,
      pricingKeys: spec.pricingProfile.tiers,
      provider: spec.key.provider,
      taskKind: spec.key.kind,
    }))

    return [...media, ...(await this.listLlmModels()), ...(await this.additional?.listPriceableModels() ?? [])]
  }

  private async listLlmModels(): Promise<PriceableModel[]> {
    if (!this.llm) {
      return []
    }
    const [provider, modelIds, names] = await Promise.all([
      this.llm.resolveProviderName(),
      this.llm.listModelIds(),
      this.llm.displayNames?.() ?? Promise.resolve(new Map<string, string>()),
    ])

    // `default` is not decoration: both LLM trace services fall back to it when
    // a call carries no model id, so a deployment that prices only `default`
    // still bills every assistant token.
    const ids = [PRICING_DEFAULT_MODEL, ...modelIds.filter((id) => id !== PRICING_DEFAULT_MODEL)]
    return [...new Set(ids)].map((model): PriceableModel => ({
      billingMetric: 'token',
      displayName: model === PRICING_DEFAULT_MODEL ? `${provider} · default` : names.get(model) ?? model,
      model,
      // Input and output tokens may be priced apart; a rule without a tier prices both.
      pricingKeys: [...LLM_TOKEN_TIERS],
      provider,
      taskKind: 'ai_chat',
    }))
  }
}

/** The model ids a saved LLM catalogue entry contributes, minus the blanks. */
export const llmModelIdsFrom = (
  options: readonly SystemModelOption[],
  configured: readonly (string | undefined)[],
): string[] => [
  ...options.filter((option) => option.capability === 'llm').map((option) => option.modelId),
  ...configured.filter((value): value is string => Boolean(value)),
]
