import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketReportsPage } from '../features/market/components/admin/admin-market-reports-page'

export const Route = createFileRoute('/admin/market/reports')({ component: AdminMarketReportsPage })
