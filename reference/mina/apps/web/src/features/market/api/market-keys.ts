import type { MarketKind } from '@mina/contracts/modules/market'

import type { MarketListFilter } from './market.client'

export const marketKeys = {
  all: ['market'] as const,
  access: () => [...marketKeys.all, 'access'] as const,
  tags: (kind?: MarketKind) => [...marketKeys.all, 'tags', kind ?? 'all'] as const,
  listings: () => [...marketKeys.all, 'listings'] as const,
  list: (filter: MarketListFilter) => [...marketKeys.listings(), 'list', filter] as const,
  featured: (kind: MarketKind) => [...marketKeys.listings(), 'featured', kind] as const,
  detail: (id: string) => [...marketKeys.listings(), 'detail', id] as const,
  reviews: (id: string) => [...marketKeys.listings(), 'reviews', id] as const,
  content: (id: string) => [...marketKeys.listings(), 'content', id] as const,
  purchases: (kind?: MarketKind) => [...marketKeys.all, 'purchases', kind ?? 'all'] as const,
  reports: () => [...marketKeys.all, 'reports'] as const,
  seller: () => [...marketKeys.all, 'seller'] as const,
  sellerListings: () => [...marketKeys.seller(), 'listings'] as const,
  sellerListingsPage: (archived: boolean) => [...marketKeys.sellerListings(), { archived }] as const,
  sellerListing: (id: string) => [...marketKeys.seller(), 'listing', id] as const,
  sellerOrders: () => [...marketKeys.seller(), 'orders'] as const,
  sources: (kind: MarketKind) => [...marketKeys.seller(), 'sources', kind] as const,
  admin: () => ['admin', 'market'] as const,
  adminQueue: () => [...marketKeys.admin(), 'queue'] as const,
  adminVersion: (id: string) => [...marketKeys.admin(), 'version', id] as const,
  adminListings: (query: Record<string, string | undefined>) => [...marketKeys.admin(), 'listings', query] as const,
  adminOrders: (query: Record<string, string | undefined>) => [...marketKeys.admin(), 'orders', query] as const,
  adminReports: (query: Record<string, string | undefined>) => [...marketKeys.admin(), 'reports', query] as const,
  adminTags: () => [...marketKeys.admin(), 'tags'] as const,
  policy: () => [...marketKeys.admin(), 'policy'] as const,
  analytics: (from: string, to: string) => [...marketKeys.admin(), 'analytics', from, to] as const,
}
