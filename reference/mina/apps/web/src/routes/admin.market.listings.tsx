import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketListingsPage } from '../features/market/components/admin/admin-market-listings-page'

export const Route = createFileRoute('/admin/market/listings')({ component: AdminMarketListingsPage })
