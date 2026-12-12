import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketOrdersPage } from '../features/market/components/admin/admin-market-orders-page'

export const Route = createFileRoute('/admin/market/orders')({ component: AdminMarketOrdersPage })
