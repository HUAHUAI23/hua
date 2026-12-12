import { createFileRoute } from '@tanstack/react-router'

import { MarketPurchasesPage } from '../features/market/components/market-purchases-page'

export const Route = createFileRoute('/account/market/purchases')({ component: MarketPurchasesPage })
