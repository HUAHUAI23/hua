import { createFileRoute, Navigate } from '@tanstack/react-router'

import { BillingPanel } from '../features/account/components/billing-panel'
import { resolveAccountAiNavigationPolicy } from '../features/account/domain/account-ai-navigation'
import { usePublicAiPlatformSettings } from '../features/account/hooks/use-ai-credentials'

export const Route = createFileRoute('/account/billing')({
  component: AccountBillingRoute,
})

/** Credits are shown while platform AI or the market is on, or a balance is left; otherwise a saved link lands on membership. */
function AccountBillingRoute() {
  const platform = usePublicAiPlatformSettings().data
  if (platform && !(platform.creditsVisible ?? platform.creditBillingEnabled)) {
    const { billingFallback } = resolveAccountAiNavigationPolicy({
      byokEnabled: platform.byokEnabled,
      creditBillingEnabled: false,
      growthEnabled: platform.growthEnabled === true,
    })
    return <Navigate replace to={billingFallback} />
  }
  return <BillingPanel />
}
