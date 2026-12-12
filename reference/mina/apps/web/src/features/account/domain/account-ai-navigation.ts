import type { UserRole } from '@mina/contracts/modules/accounts'

/** What the sidebar usage card shows above storage. */
export type AccountUsageCell = 'credits' | 'membership'

export interface AccountAiNavigationPolicy {
  /** Credits and their ledger: platform AI on, the creative market on, or credits left to spend. */
  showBilling: boolean
  /** The creative market and its account pages. */
  showMarket: boolean
  showCredentials: boolean
  /** Membership and invitations: the growth switch is on and the account can use its own keys. */
  showGrowth: boolean
  showPlatformControls: boolean
  /** Credits while they are visible, then membership when growth is on. */
  usageCells: AccountUsageCell[]
  /** Where the credit ledger sends people while there are no credits. */
  billingFallback: '/account/membership' | '/account/storage'
}

export const resolveAccountAiNavigationPolicy = (input: {
  byokEnabled: boolean
  creditBillingEnabled: boolean
  /** The server's answer for this account; absent from an older server, credits follow platform AI. */
  creditsVisible?: boolean
  growthEnabled?: boolean
  marketEnabled?: boolean
  role?: UserRole
}): AccountAiNavigationPolicy => {
  const showGrowth = input.byokEnabled && input.growthEnabled === true
  const credits = input.creditsVisible ?? input.creditBillingEnabled
  return {
    showBilling: credits,
    showMarket: input.marketEnabled === true,
    showCredentials: input.byokEnabled,
    showGrowth,
    showPlatformControls: input.byokEnabled && input.role === 'admin',
    usageCells: [
      ...(credits ? ['credits' as const] : []),
      ...(showGrowth ? ['membership' as const] : []),
    ],
    billingFallback: showGrowth ? '/account/membership' : '/account/storage',
  }
}
