import { createFileRoute } from '@tanstack/react-router'

import { ListingEditorPage } from '../features/market/components/seller/listing-editor-page'

export const Route = createFileRoute('/account/market/listings/$listingId')({ component: ListingEditorRoute })

function ListingEditorRoute() {
  const { listingId } = Route.useParams()
  return <ListingEditorPage key={listingId} listingId={listingId} />
}
