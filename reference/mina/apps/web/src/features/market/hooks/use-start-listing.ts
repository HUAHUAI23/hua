import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { MarketKind } from '@mina/contracts/modules/market'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'

import { getErrorMessage } from '../../../lib/http'
import { createSellerListing } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { useMarketAccess } from './use-market'

/**
 * Starting a listing from anywhere: a draft of the chosen kind is created and the seller lands in its
 * first step. `canSell` is false only once the server has said so, so the entry never flickers off.
 */
export function useStartListing() {
  const access = useMarketAccess()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const create = useMutation({
    mutationFn: (kind: MarketKind) => createSellerListing({ kind, draft: {} }),
    onSuccess: async listing => {
      await queryClient.invalidateQueries({ queryKey: marketKeys.sellerListings() })
      void navigate({ to: '/account/market/listings/$listingId', params: { listingId: listing.id } })
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return {
    canSell: access.data?.canSell !== false,
    settlementDays: access.data?.settlementDays,
    start: (kind: MarketKind) => create.mutate(kind),
    pendingKind: create.isPending ? create.variables : undefined,
  }
}
