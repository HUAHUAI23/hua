import type { MinaLocale } from '@mina/i18n'

/**
 * Locale helpers for the prompt surfaces a chain owns in code: the
 * system and output protocols. The user-editable middle layer is not
 * written here — it is authored as markdown in `chains/prompt-pack`
 * and reached through `promptPackModules`.
 */
export type LocalizedPromptText<T> = Record<MinaLocale, T>

export const localizedPromptText = <T>(localized: LocalizedPromptText<T>) =>
  (locale: MinaLocale): T => localized[locale] ?? localized.en

export const localizedPromptRenderer = (
  localized: LocalizedPromptText<(locale: MinaLocale) => string>,
) =>
  (locale: MinaLocale): string => (localized[locale] ?? localized.en)(locale)
