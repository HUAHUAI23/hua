import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketAnalyticsPage } from '../features/market/components/admin/admin-market-analytics-page'

export const Route = createFileRoute('/admin/market/analytics')({ component: AdminMarketAnalyticsPage })
