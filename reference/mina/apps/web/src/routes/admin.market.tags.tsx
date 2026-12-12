import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketTagsPage } from '../features/market/components/admin/admin-market-tags-page'

export const Route = createFileRoute('/admin/market/tags')({ component: AdminMarketTagsPage })
