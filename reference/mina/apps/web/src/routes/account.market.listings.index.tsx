import { createFileRoute } from '@tanstack/react-router'

import { SellerCenterPage } from '../features/market/components/seller/seller-center-page'

export const Route = createFileRoute('/account/market/listings/')({ component: SellerCenterPage })
