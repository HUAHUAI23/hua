import type { Ledger } from '../../../api/src/contracts/ledger.ts'

export type { PriceSpec } from '../../../api/src/contracts/billing.ts'
export type {
  CallCheck, CallRef, CallState, Hold, Model, Release, ReleaseReason, Reservation, Settlement, Usage,
} from '../../../api/src/contracts/ledger.ts'

export type GatewayKind = 'llm' | 'image' | 'video'
export type Identity = { accountId: string; deviceId: string }

/** Online decision for one capability. Only this version can admit a new hold. */
export type Authorization = {
  models: readonly string[]
  tier: string
  concurrency: number
  priority: number
  entitlementVersion: bigint
}

/**
 * Mutations share the caller's database transaction with the gateway record.
 * Only CLD-API prices usage. Retry the original account and ref before checking
 * current eligibility. Resolve an uncertain commit with lookup.
 */
export interface GatewayCloudApi<Tx> extends Pick<Ledger<Tx>, 'reserve' | 'renew' | 'settle' | 'release' | 'lookup'> {
  /** Verify the live session and device binding, including revocation. */
  authenticate(token: string, deviceId: string): Promise<Identity>
  /** Reject a model outside the account's current online entitlement. */
  authorize(accountId: string, kind: GatewayKind, model: string): Promise<Authorization>
}
