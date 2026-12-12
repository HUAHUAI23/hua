import type { GrowthMemberFilter, GrowthMemberListResponse, GrowthOverview } from '@mina/contracts/modules/growth'

export interface GrowthAnalyticsWindow {
  from: string
  to: string
  asOf: string
  environment: 'production' | 'sandbox'
}

/** Read model for operations analytics. Never mutates payments or membership entitlements. */
export interface GrowthAnalyticsRepository {
  overview(window: GrowthAnalyticsWindow): Promise<GrowthOverview>
  members(query: GrowthMemberFilter, asOf: string): Promise<GrowthMemberListResponse>
}
