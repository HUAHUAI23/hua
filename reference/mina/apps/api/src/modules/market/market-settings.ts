import { MarketPolicySchema, type MarketPolicy } from '@mina/contracts/modules/market'

import type { MinaDbClient } from '../../db/client'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import { CachedSetting } from '../system-settings/cached-setting'

export const MARKET_POLICY_KEY = 'market.policy'

/** Closed until an administrator opens it; every other value works untouched. */
export const defaultMarketPolicy = (): MarketPolicy => ({
  enabled: false,
  listingEligibility: 'members',
  priceMin: 0,
  priceMax: 500,
  priceSteps: [0, 10, 30, 50, 100, 200, 500],
  commissionBps: 2_000,
  settlementDays: 7,
  trialTurnLimit: 10,
  trialRetentionDays: 7,
})

export const createMarketSettings = (db: MinaDbClient, bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>) =>
  new CachedSetting<MarketPolicy>(db, MARKET_POLICY_KEY, MarketPolicySchema, defaultMarketPolicy, bridge ? { bridge } : {})

export type MarketSettings = ReturnType<typeof createMarketSettings>
