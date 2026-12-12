import { DEFAULT_RUNTIME_RETENTION_POLICY, type RuntimeRetentionPolicy } from '@mina/contracts/modules/storage'

/** Defaults collect every category; a focused test enables only what it exercises. */
export const retentionPolicyWithAllDisabled = (): RuntimeRetentionPolicy => {
  const policy = structuredClone(DEFAULT_RUNTIME_RETENTION_POLICY)
  for (const rule of Object.values(policy.rules)) rule.enabled = false
  return policy
}
