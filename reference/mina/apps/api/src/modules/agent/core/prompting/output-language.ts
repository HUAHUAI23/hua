import type { MinaLocale } from '@mina/i18n'

const outputLanguageByLocale = {
  en: 'English',
  'zh-Hans': '简体中文',
} satisfies Record<MinaLocale, string>

/**
 * Locale data, not prompt content: the human-readable language name a
 * chain interpolates into its own task instructions. The shared platform
 * language protocol is enforced separately at assembly and model-call time.
 */
export const outputLanguageName = (locale: MinaLocale): string =>
  outputLanguageByLocale[locale]
