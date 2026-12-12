import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { MarketKind } from '@mina/contracts/modules/market'

import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { useAuth } from '../../auth/components/auth-provider'
import {
  getMarketAccess,
  getMarketListing,
  listFeaturedListings,
  listMarketListings,
  listMarketPurchases,
  listMarketReviews,
  listMarketTags,
  listMyMarketReports,
  listSellerListings,
  listSellerOrders,
  type MarketListFilter,
} from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { adminAccessOf } from '../../admin/domain/admin-access'

/** The market switch rides on the platform settings every page already loads. */
export const useMarketEnabled = (): boolean => usePublicAiPlatformSettings().data?.marketEnabled === true

export const useMarketAccess = (enabled = true) => useQuery({ queryKey: marketKeys.access(), queryFn: getMarketAccess, enabled, staleTime: 60_000 })

export const useMarketTags = (kind?: MarketKind) => useQuery({ queryKey: marketKeys.tags(kind), queryFn: () => listMarketTags(kind), staleTime: 5 * 60_000 })

export const useMarketListings = (filter: MarketListFilter) => useInfiniteQuery({
  queryKey: marketKeys.list(filter),
  queryFn: ({ pageParam }) => listMarketListings(filter, pageParam),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
  placeholderData: previous => previous,
  staleTime: 30_000,
})

export const useFeaturedListings = (kind: MarketKind) => useQuery({ queryKey: marketKeys.featured(kind), queryFn: () => listFeaturedListings(kind), staleTime: 60_000 })

export const useMarketListing = (id: string) => useQuery({ queryKey: marketKeys.detail(id), queryFn: () => getMarketListing(id) })

export const useMarketReviews = (id: string, enabled = true) => useInfiniteQuery({
  queryKey: marketKeys.reviews(id),
  queryFn: ({ pageParam }) => listMarketReviews(id, pageParam),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
  enabled,
})

export const useMarketPurchases = (kind?: MarketKind) => useInfiniteQuery({
  queryKey: marketKeys.purchases(kind),
  queryFn: ({ pageParam }) => listMarketPurchases(kind, pageParam),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
})

export const useMyMarketReports = () => useInfiniteQuery({
  queryKey: marketKeys.reports(),
  queryFn: ({ pageParam }) => listMyMarketReports(pageParam),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
})

export const useSellerListings = (archived = false) => useInfiniteQuery({
  queryKey: marketKeys.sellerListingsPage(archived),
  queryFn: ({ pageParam }) => listSellerListings(pageParam, archived),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
})

export const useSellerOrders = (enabled: boolean) => useInfiniteQuery({
  queryKey: marketKeys.sellerOrders(),
  queryFn: ({ pageParam }) => listSellerOrders(pageParam),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor,
  enabled,
})

/** Administration reads only run for administrators; the routes are reachable by URL. */
/** Operators and administrators run the market's administration pages. */
export const useIsAdmin = (): boolean => adminAccessOf(useAuth().user?.role).operate
