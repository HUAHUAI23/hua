import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketSettingsPage } from '../features/market/components/admin/admin-market-settings-page'

export const Route = createFileRoute('/admin/market/settings')({ component: AdminMarketSettingsPage })
