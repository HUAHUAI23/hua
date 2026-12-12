import type { PaymentCurrency } from '@mina/contracts/modules/payments'
import type { MinaLocale } from '@mina/i18n'

const formatters = new Map<string, Intl.NumberFormat>()

/** `3990` fen → "¥39.90" in either language; whole amounts drop the decimals ("¥399"). */
export const formatMoney = (amountMinor: number, currency: PaymentCurrency, locale: MinaLocale): string => {
  const whole = amountMinor % 100 === 0
  const key = `${locale}:${currency}:${whole}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })
    formatters.set(key, formatter)
  }
  return formatter.format(amountMinor / 100)
}

/** Yuan as typed in a field → fen; undefined when empty. Rounds to the cent. */
export const toMinor = (major: number | undefined): number | undefined => major === undefined ? undefined : Math.round(major * 100)
export const toMajor = (minor: number | null | undefined): number | undefined => minor === null || minor === undefined ? undefined : minor / 100
