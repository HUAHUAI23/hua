import type { ModelProviderAdmission } from './provider-queue'

/** The membership token quota as the model gateways see it. */
export interface TokenQuotaGate {
  /** Read once per binding; while false the binding keeps its original admission untouched. */
  enabled(): boolean
  /** Resolves when the account may make another call on its own key; throws a quota error otherwise. */
  assertTokens(accountId: string): Promise<void>
}

/**
 * Puts the token quota in front of a BYOK call's admission, so it is checked once per model
 * call, on every path, before the call waits for capacity. Nothing else about admission changes.
 */
export const withTokenQuota = (admission: ModelProviderAdmission, accountId: string, quota: TokenQuotaGate): ModelProviderAdmission =>
  ({ capacity: slots => admission.capacity?.(slots) ?? 1,
    acquire: async (key, input) => { await quota.assertTokens(accountId); return admission.acquire(key, input) } })
