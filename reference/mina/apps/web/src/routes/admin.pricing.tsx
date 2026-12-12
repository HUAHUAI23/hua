import { createFileRoute } from '@tanstack/react-router'

import { AdminPricingPanel } from '../features/admin/components/admin-pricing-panel'

export const Route = createFileRoute('/admin/pricing')({
  component: AdminPricingPanel,
})
