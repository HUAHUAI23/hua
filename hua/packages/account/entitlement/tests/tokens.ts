import { createFakeCloudAccess } from '@hua/account'
import { uuidv7 } from '@hua/ids'
import { generateKeyPair, SignJWT } from 'jose'

export const identity = { userId: uuidv7(), accountId: uuidv7(), environment: 'prod' }
export const access = (): ReturnType<typeof createFakeCloudAccess> => createFakeCloudAccess(async () => { throw new Error('Unexpected network request') })
export const iat = 1800000000
export const exp = iat + 86400
export const grace = exp + 7 * 86400
export const quotas = { monthly_credits: '9007199254740993', concurrency: 0, space_quota_bytes: '9223372036854775807' }
const pairs = await Promise.all([generateKeyPair('EdDSA'), generateKeyPair('EdDSA')] as const)
export const keys = new Map([['first', pairs[0].publicKey], ['second', pairs[1].publicKey]])

export function sign(overrides: Record<string, unknown> = {}, kid = 'first', signer: 0 | 1 = 0): Promise<string> {
  return new SignJWT({
    sub: identity.userId, account_id: identity.accountId, plan: 'studio', features: ['preview'], kid,
    quotas, iat, exp, grace_until: grace, ...overrides,
  }).setProtectedHeader({ alg: 'EdDSA', kid }).sign(pairs[signer].privateKey)
}
