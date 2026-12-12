import { createFileRoute } from '@tanstack/react-router'

import { MarketMyReportsPage } from '../features/market/components/market-my-reports-page'

export const Route = createFileRoute('/account/market/reports')({ component: MarketMyReportsPage })
