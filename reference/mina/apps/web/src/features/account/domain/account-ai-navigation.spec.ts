import { describe, expect, test } from 'bun:test'

import { resolveAccountAiNavigationPolicy } from './account-ai-navigation'

describe('account AI navigation policy', () => {
  test('hides BYOK controls behind the feature flag and keeps storage reachable', () => {
    expect(resolveAccountAiNavigationPolicy({
      byokEnabled: false,
      creditBillingEnabled: false,
      role: 'admin',
    })).toEqual({
      showBilling: false,
      showMarket: false,
      showCredentials: false,
      showGrowth: false,
      showPlatformControls: false,
      usageCells: [],
      billingFallback: '/account/storage',
    })
  })

  test('platform AI on shows credits and membership; off leaves membership alone', () => {
    const on = resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: true, growthEnabled: true })
    expect([on.usageCells, on.showBilling, on.showGrowth]).toEqual([['credits', 'membership'], true, true])
    const off = resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: false, growthEnabled: true })
    expect([off.usageCells, off.showBilling, off.showGrowth, off.billingFallback]).toEqual([['membership'], false, true, '/account/membership'])
    const noGrowth = resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: true })
    expect(noGrowth.usageCells).toEqual(['credits'])
  })

  test('the server decides whether credits show: the market or a balance keeps them with platform AI off', () => {
    const market = resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: false, creditsVisible: true, growthEnabled: true, marketEnabled: true })
    expect([market.showBilling, market.showMarket, market.usageCells]).toEqual([true, true, ['credits', 'membership']])
    const none = resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: true, creditsVisible: false })
    expect([none.showBilling, none.showMarket, none.usageCells]).toEqual([false, false, []])
  })

  test('shows platform controls only to administrators', () => {
    expect(resolveAccountAiNavigationPolicy({
      byokEnabled: true,
      creditBillingEnabled: true,
      role: 'user',
    }).showPlatformControls).toBe(false)
    expect(resolveAccountAiNavigationPolicy({
      byokEnabled: true,
      creditBillingEnabled: true,
      role: 'admin',
    }).showPlatformControls).toBe(true)
  })

  test('shows membership and invitations only while growth is on and own keys are allowed', () => {
    expect(resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: true }).showGrowth).toBe(false)
    expect(resolveAccountAiNavigationPolicy({ byokEnabled: true, creditBillingEnabled: true, growthEnabled: true }).showGrowth).toBe(true)
    expect(resolveAccountAiNavigationPolicy({ byokEnabled: false, creditBillingEnabled: true, growthEnabled: true }).showGrowth).toBe(false)
  })
})
