/**
 * What a language-model picker lists (docs/design/language-models): the catalogue's recommended
 * models first, tagged with why; then the rest of the catalogue in the administrators' order; then
 * whatever else a relay lists. Choices carry official ids; a relay's own names stay out of sight.
 * The canvas is never offered a model known to read text only, and a relay is never offered a
 * model it does not carry.
 */
import {
  type LanguageModelEntry,
  type LanguageModelPick,
  type LanguageModelPrice,
  type PlatformLanguageModel,
  type PlatformLanguageModelPrice,
  type PlatformLanguageModelsResponse,
} from '@mina/contracts/modules/language-models'
import { type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type { ModelChoice } from '../../../components/settings/model-choice-picker'
import type { WebMessages } from '../../../lib/i18n-messages'

export type LanguageModelUse = 'canvas' | 'script'

const pickLabel = (pick: LanguageModelPick, m: WebMessages): string =>
  ({ value: m.llm_pick_value(), allround: m.llm_pick_allround(), strongest: m.llm_pick_strongest() })[pick]

const amount = (value: number): string => value > 0 && value < 1 ? value.toFixed(2) : String(value)

/** "¥1 / ¥4 · 空闲时段": input / output, then when it holds. */
export const formatLanguageModelPrice = (price: LanguageModelPrice): string => {
  const symbol = price.currency === 'USD' ? '$' : '¥'
  return `${symbol}${amount(price.input)} / ${symbol}${amount(price.output)}${price.note ? ` · ${price.note}` : ''}`
}

export const languageModelLabel = (models: readonly LanguageModelEntry[] | undefined, id: string): string =>
  models?.find(model => model.id === id)?.displayName ?? id

/** A model the catalogue knows reads text only: the canvas assistant cannot look at images with it. */
export const isTextOnlyLanguageModel = (models: readonly LanguageModelEntry[] | undefined, id: string): boolean =>
  models?.some(model => model.id === id && model.vision === false) ?? false

export const languageModelChoices = ({ models, upstream, listed = [], use, m }: {
  models: readonly LanguageModelEntry[] | undefined
  /** The relay the connection goes through; absent for the vendor's API or the platform as a whole. */
  upstream?: AiUpstream | undefined
  /** What the relay or connection itself lists, by its own names. */
  listed?: readonly string[]
  use: LanguageModelUse
  m: WebMessages
}): ModelChoice[] => {
  const catalogue = (models ?? []).filter(model => model.enabled
    && !(upstream && model.relayNames[upstream] === null)
    && !(use === 'canvas' && model.vision === false))
  const recommended = (model: LanguageModelEntry) => Boolean(model.pick)
  const choice = (model: LanguageModelEntry): ModelChoice => ({
    value: model.id,
    label: model.displayName ?? model.id,
    group: recommended(model) ? m.llm_group_recommended() : m.llm_group_more(),
    ...(model.note ? { note: model.note } : {}),
    // On a person's own key their provider bills them: no price is shown here.
    ...(model.pick ? { tag: pickLabel(model.pick, m) } : {}),
    ...(model.vision !== undefined ? { vision: model.vision } : {}),
  })
  // The relay's own names for catalogue models are those models, already listed by their official ids.
  const known = new Set((models ?? []).flatMap(model => [model.id, ...(upstream && model.relayNames[upstream] ? [model.relayNames[upstream]!] : [])]))
  const others = [...new Set(listed)].filter(model => model && !known.has(model))
    .map((model): ModelChoice => ({ value: model, label: model, ...(catalogue.length ? { group: m.llm_group_other() } : {}) }))
  return [...catalogue.filter(recommended).map(choice), ...catalogue.filter(model => !recommended(model)).map(choice), ...others]
}

const credits = (value: number): string => value >= 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value * 1000) / 1000)

/** "输入 1 · 输出 2 积分/千 Token", or one price when input and output cost the same. */
export const formatPlatformPrice = (price: PlatformLanguageModelPrice, m: WebMessages): string =>
  price.input === price.output
    ? m.llm_platform_price_same({ price: credits(price.input) })
    : m.llm_platform_price({ input: credits(price.input), output: credits(price.output) })

/**
 * The platform's models a conversation may switch to, with what each costs in credits: the
 * recommended ones first. The canvas is not offered a model known to read text only.
 */
export const platformModelChoices = (offer: PlatformLanguageModelsResponse | undefined, use: LanguageModelUse, m: WebMessages): ModelChoice[] => {
  const usable = (offer?.items ?? []).filter((model: PlatformLanguageModel) => model.price && !(use === 'canvas' && model.vision === false))
  const choice = (model: PlatformLanguageModel): ModelChoice => ({
    value: model.id,
    label: model.displayName ?? model.id,
    group: model.pick ? m.llm_group_recommended() : m.llm_group_more(),
    ...(model.note ? { note: model.note } : {}),
    ...(model.price ? { meta: formatPlatformPrice(model.price, m) } : {}),
    ...(model.pick ? { tag: pickLabel(model.pick, m) } : {}),
    ...(model.vision !== undefined ? { vision: model.vision } : {}),
  })
  return [...usable.filter(model => model.pick).map(choice), ...usable.filter(model => !model.pick).map(choice)]
}
