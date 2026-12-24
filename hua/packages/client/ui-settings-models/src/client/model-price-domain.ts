/** Pure draft, validation, and lookup rules for the chat model price editor. */

import type { ChatModelPriceEntry, LlmCurrency, LlmModelPriceInput } from '@hua/connections/types'

/** Currencies a user may enter rates in. */
export const PRICE_CURRENCIES: readonly LlmCurrency[] = ['CNY', 'USD']

/** Editable rate fields in display order. */
export const PRICE_RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

/** One editable rate field. */
export type PriceRateField = typeof PRICE_RATE_FIELDS[number]

/** Text state of the price editor. */
export type PriceDraft = { readonly currency: LlmCurrency } & Readonly<Record<PriceRateField, string>>

/** Validation outcome: either the Remote input or the fields that need correction. */
export type PriceDraftResult =
  | { readonly ok: true; readonly value: LlmModelPriceInput }
  | { readonly ok: false; readonly invalid: readonly PriceRateField[] }

/**
 * Prefill the editor from the price currently in effect.
 * @param entry - Price row being edited.
 * @returns Draft with the effective rates, or blank CNY fields when the model has no price.
 */
export function createPriceDraft(entry: ChatModelPriceEntry): PriceDraft {
  const price = entry.effective
  if (!price) return { currency: 'CNY', input: '', output: '', cacheRead: '', cacheWrite: '' }
  return {
    currency: price.currency,
    input: String(price.input),
    output: String(price.output),
    cacheRead: String(price.cacheRead),
    cacheWrite: String(price.cacheWrite),
  }
}

/**
 * Check the draft. Input and output are required; blank cache rates are omitted so the Host applies
 * the input rate. An explicit zero is a free price.
 * @param entry - Price row the draft belongs to.
 * @param draft - Current editor text.
 * @returns Remote input, or the invalid field names.
 */
export function validatePriceDraft(
  entry: Pick<ChatModelPriceEntry, 'provider' | 'model'>,
  draft: PriceDraft,
): PriceDraftResult {
  const invalid: PriceRateField[] = []
  const rates: Partial<Record<PriceRateField, number>> = {}
  for (const field of PRICE_RATE_FIELDS) {
    const text = draft[field].trim()
    if (!text) {
      if (field === 'input' || field === 'output') invalid.push(field)
      continue
    }
    const value = Number(text)
    if (!Number.isFinite(value) || value < 0) invalid.push(field)
    else rates[field] = value
  }
  const { input, output, cacheRead, cacheWrite } = rates
  if (invalid.length || input === undefined || output === undefined) return { ok: false, invalid }
  return {
    ok: true,
    value: {
      provider: entry.provider,
      model: entry.model,
      currency: draft.currency,
      input,
      output,
      ...(cacheRead === undefined ? {} : { cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWrite }),
    },
  }
}

/**
 * Filter price rows by model ID or provider name.
 * @param entries - All price rows.
 * @param search - Free text; blank keeps every row.
 * @returns Matching rows in their original order.
 */
export function filterPriceEntries(entries: readonly ChatModelPriceEntry[], search: string): readonly ChatModelPriceEntry[] {
  const needle = search.trim().toLocaleLowerCase()
  if (!needle) return entries
  return entries.filter(entry => `${entry.providerName}\n${entry.model}`.toLocaleLowerCase().includes(needle))
}

/**
 * Split a `provider/model` key that has no price row yet. Known providers win so that a provider
 * ID containing a slash stays whole; otherwise the first slash separates, because model IDs may contain slashes.
 * @param modelKey - Key carried by a missing-price error.
 * @param providers - Provider IDs already listed.
 * @returns Provider and model, or `undefined` when the key names no model.
 */
export function splitModelKey(
  modelKey: string,
  providers: readonly string[],
): { readonly provider: string; readonly model: string } | undefined {
  const known = [...providers].sort((left, right) => right.length - left.length)
    .find(provider => modelKey.startsWith(`${provider}/`))
  const slash = known?.length ?? modelKey.indexOf('/')
  if (slash <= 0 || slash >= modelKey.length - 1) return undefined
  return { provider: modelKey.slice(0, slash), model: modelKey.slice(slash + 1) }
}
