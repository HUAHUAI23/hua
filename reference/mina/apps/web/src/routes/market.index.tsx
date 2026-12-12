import { createFileRoute } from '@tanstack/react-router'

import { MarketPage } from '../features/market/components/market-page'

export const Route = createFileRoute('/market/')({ component: MarketPage })
