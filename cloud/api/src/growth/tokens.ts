import { SignJWT } from 'jose'
import { commerceSchemas } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import { readAccountEntitlements, readClockTimestamp } from './periods.ts'
import { graceSeconds, tokenSeconds, type SigningKeys } from './signing-keys.ts'

/** Signs the current entitlements of an authenticated account. Issuing a token never changes growth data. */
export class EntitlementTokens {
  constructor(
    private readonly db: CloudDatabase,
    private readonly keys: Pick<SigningKeys, 'current'>,
  ) {}

  /**
   * @param owner User and account from the authenticated session.
   * @param now Reference server timestamp (defaults to PostgreSQL `clock_timestamp()`).
   * @returns Signed JWT with `EntitlementClaims`. Paid online calls must check the live entitlements instead.
   */
  async issue({ userId, accountId }: { readonly userId: string; readonly accountId: string }, now?: Date): Promise<string> {
    const { at, tier, features, quotas, key } = await this.db.transaction(async tx => {
      const at = now ?? await readClockTimestamp(tx)
      return { at, ...await readAccountEntitlements(tx, accountId, at), key: await this.keys.current(tx) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    const iat = Math.floor(at.getTime() / 1000)
    const claims = commerceSchemas.EntitlementClaims.parse({
      sub: userId, account_id: accountId, plan: tier, features, kid: key.kid,
      quotas: {
        monthly_credits: String(quotas.monthlyCredits),
        concurrency: quotas.concurrency,
        space_quota_bytes: String(quotas.spaceQuotaBytes),
      },
      iat, exp: iat + tokenSeconds, grace_until: iat + tokenSeconds + graceSeconds,
    })
    return new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', kid: key.kid }).sign(key.privateKey)
  }
}
