import type { CreditTopUpPack } from '@mina/contracts/modules/billing'

/** What a pack lands in the account: its credits plus the bonus. */
export const packTotal = (pack: CreditTopUpPack): number => pack.credits + pack.bonusCredits

/** Credits a buyer gets for each yuan, the number that makes packs comparable. */
export const creditsPerYuan = (pack: CreditTopUpPack): number => packTotal(pack) / (pack.amountMinor / 100)

/** Packs as buyers compare them: cheapest first. Saving stores them in this order. */
export const byPrice = (packs: readonly CreditTopUpPack[]): CreditTopUpPack[] =>
  [...packs].sort((a, b) => a.amountMinor - b.amountMinor || a.id.localeCompare(b.id))

/**
 * Packs that give fewer credits per yuan than a cheaper one: paying more for a worse rate is
 * almost always a slip. Only flagged, never refused.
 */
export const worseValuePacks = (packs: readonly CreditTopUpPack[]): Set<string> => {
  const flagged = new Set<string>()
  let best = 0
  for (const pack of byPrice(packs)) {
    const rate = creditsPerYuan(pack)
    if (rate < best - 1e-9) flagged.add(pack.id)
    best = Math.max(best, rate)
  }
  return flagged
}

/** The pack "add" proposes: twice the price of the dearest one at its rate, or a 10-yuan start. */
export const nextPack = (packs: readonly CreditTopUpPack[], id: string): CreditTopUpPack => {
  const last = byPrice(packs).at(-1)
  if (!last) return { id, amountMinor: 1_000, credits: 1_000, bonusCredits: 0 }
  return { id, amountMinor: last.amountMinor * 2, credits: last.credits * 2, bonusCredits: 0 }
}
