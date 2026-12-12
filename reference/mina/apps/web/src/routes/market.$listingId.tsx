import { createFileRoute } from '@tanstack/react-router'

import { MarketListingPage } from '../features/market/components/market-listing-page'

export const Route = createFileRoute('/market/$listingId')({ component: MarketListingRoute })

function MarketListingRoute() {
  const { listingId } = Route.useParams()
  return <MarketListingPage key={listingId} listingId={listingId} />
}
