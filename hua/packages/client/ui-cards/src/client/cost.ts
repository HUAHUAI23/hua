/** Localized display of cloud credits and the specification that decided a price. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CLOUD_CREDIT_CURRENCY } from '@hua/contracts'
import type { CanvasCardsLocaleKey } from './locales.ts'

type Translate = PropsLocale<'huaCards'>['t']

/**
 * @param estimate - Price shown before submission, with its billing currency.
 * @param actual - Settled amount if reported, including zero.
 * @param t - Card dictionary.
 * @returns Cost text without labeling a missing quote as a free generation.
 */
export function formatGenerationCost(
  estimate: { readonly amount: number; readonly currency: string },
  actual: number | undefined,
  t: Translate,
): string {
  const { currency } = estimate
  if (currency === 'UNPRICED') return t('priceUnknown')
  if (actual === undefined && currency === CLOUD_CREDIT_CURRENCY && estimate.amount === 0) {
    return t('approvalEstimateUnknown')
  }
  const amount = actual ?? estimate.amount
  const formatted = formatCredits({ currency, amount }, t)
    ?? `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 10, useGrouping: false })}`
  return t(actual === undefined ? 'estimateLabel' : 'actualLabel').replace('{amount}', formatted)
}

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

const values: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  low: 'specLow', medium: 'specMedium', high: 'specHigh', auto: 'approvalAutomatic', adaptive: 'approvalAutomatic',
  text_to_video: 'shotTextVideo', first_frame: 'shotFirstVideo', first_last_frame: 'shotBothVideo', reference_images: 'shotRefVideo',
}

/**
 * @param spec - Submitted parameters that decided the price.
 * @param t - Card dictionary.
 * @returns One line such as `Resolution 720p · Quality High`. Unknown parameters keep their submitted name.
 */
export function formatSpec(spec: Readonly<Record<string, string>>, t: Translate): string {
  return Object.entries(spec).map(([name, value]) => {
    if (name === 'registration' && value === 'image') return t('specRegistration')
    if (name === 'service') return `${t('specService')} ${value}`
    const key = Object.hasOwn(SPEC_LABEL_KEYS, name) ? SPEC_LABEL_KEYS[name] : undefined
    const label = Object.hasOwn(values, value) ? values[value] : undefined
    return `${key ? t(key) : name} ${label ? t(label) : value}`
  }).join(' · ')
}
