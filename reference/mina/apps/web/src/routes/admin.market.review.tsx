import { createFileRoute } from '@tanstack/react-router'

import { AdminMarketReviewPage } from '../features/market/components/admin/admin-market-review-page'

export const Route = createFileRoute('/admin/market/review')({ component: AdminMarketReviewPage })
