/** Localized display of cloud credits and the specification that decided a price. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CLOUD_CREDIT_CURRENCY } from '@hua/contracts'
import type { CanvasCardsLocaleKey } from './locales.ts'

type Translate = PropsLocale<'huaCards'>['t']

const SPEC_LABEL_KEYS: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  resolution: 'specResolution',
  size: 'specSize',
  imageSize: 'specSize',
  quality: 'specQuality',
}

/**
 * @param estimate - Recorded amount and currency code.
 * @param t - Card dictionary.
 * @returns Localized credit text, or undefined when the amount is in a real currency.
 */
export function formatCredits(estimate: { readonly amount: number; readonly currency: string }, t: Translate): string | undefined {
  return estimate.currency === CLOUD_CREDIT_CURRENCY ? t('creditAmount', { amount: String(estimate.amount) }) : undefined
}

/**
 * @param spec - Submitted parameters that decided the price.
 * @param t - Card dictionary.
 * @returns One line such as `Resolution 720p · Quality high`. Unknown parameters keep their submitted name.
 */
export function formatSpec(spec: Readonly<Record<string, string>>, t: Translate): string {
  return Object.entries(spec).map(([name, value]) => {
    const key = Object.hasOwn(SPEC_LABEL_KEYS, name) ? SPEC_LABEL_KEYS[name] : undefined
    return `${key ? t(key) : name} ${value}`
  }).join(' · ')
}
