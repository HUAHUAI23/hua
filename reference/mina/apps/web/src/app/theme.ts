/**
 * The theme is saved on the account and mirrored to local storage on each device. `index.html`
 * reads the same key before the first paint, so a dark device never flashes the light page while
 * the bundle loads; `AccountThemeSync` then applies the account's choice once the user is known.
 */
import { ThemePreferenceSchema, type ThemePreference } from '@mina/contracts/modules/accounts'

export const themeStorageKey = 'mina.theme'

/** The browser chrome colour per resolved theme: each theme's `--background`. */
export const themeChromeColors = { light: '#ffffff', dark: '#191918' } as const

export const themeOptions = ThemePreferenceSchema.options

export const isThemeOption = (value: string | undefined): value is ThemePreference =>
  themeOptions.includes(value as ThemePreference)
