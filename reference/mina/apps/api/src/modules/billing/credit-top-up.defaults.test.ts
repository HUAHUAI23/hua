import { describe, expect, test } from 'bun:test'
import { CreditTopUpConfigSchema } from '@mina/contracts/modules/billing'

import { defaultCreditTopUpConfig } from './credit-top-up.service'

describe('credit top-up defaults', () => {
  test('keep yuan prices unchanged and grant one hundred credits per yuan', () => {
    const config = defaultCreditTopUpConfig()
    expect(config.packs).toEqual([
      { id: 'pack-10', amountMinor: 1_000, credits: 1_000, bonusCredits: 0 },
      { id: 'pack-30', amountMinor: 3_000, credits: 3_000, bonusCredits: 150 },
      { id: 'pack-68', amountMinor: 6_800, credits: 6_800, bonusCredits: 500 },
      { id: 'pack-128', amountMinor: 12_800, credits: 12_800, bonusCredits: 1_280 },
    ])
    expect(CreditTopUpConfigSchema.safeParse(config).success).toBe(true)
  })
})
