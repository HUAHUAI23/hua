import { uuidv7 } from '@hua/ids'
import { expect, it } from 'vitest'
import { entitlementState, verifyEntitlement } from '../src/token.ts'
import { access, exp, grace, iat, identity, keys, quotas, sign } from './tokens.ts'

const binding = access().bind(identity)
const verify = (token: string, now = iat * 1000) => verifyEntitlement(token, binding, keys, () => now)

it('checks the signed interval on every read, including resume and clock rollback', async () => {
  const token = await sign()
  expect(await verify(token, iat * 1000 - 1)).toBeNull()
  const value = await verify(token)
  expect(value).toMatchObject({
    plan: 'studio', features: ['preview'], expiresAt: exp * 1000, graceUntil: grace * 1000,
    quotas: { monthlyCredits: '9007199254740993', concurrency: 0, spaceQuotaBytes: '9223372036854775807' },
  })
  if (!value) throw new Error('Expected verified claims')
  expect(entitlementState(value, iat * 1000)).toBe('valid')
  expect(entitlementState(value, exp * 1000 - 1)).toBe('valid')
  expect(entitlementState(value, exp * 1000)).toBe('grace')
  expect(entitlementState(value, grace * 1000 - 1)).toBe('grace')
  expect(entitlementState(value, grace * 1000)).toBe('expired')
  expect(entitlementState(value, iat * 1000 - 1)).toBe('invalid')
})

it('accepts rotated keys and rejects unknown, mismatched and incorrectly signed tokens', async () => {
  expect(await verify(await sign({}, 'second', 1))).toBeTruthy()
  expect(await verify(await sign({}, 'unknown'))).toBeNull()
  expect(await verify(await sign({}, 'first', 1))).toBeNull()
  expect(await verify(await sign({ kid: 'second' }))).toBeNull()
  expect(await verify('not-a-jwt')).toBeNull()
})

it.each([
  { sub: uuidv7() }, { account_id: uuidv7() }, { plan: '' }, { features: [''] }, { features: [1] },
  { quotas: { ...quotas, concurrency: -1 } }, { quotas: { ...quotas, monthly_credits: 1 } },
  { quotas: { ...quotas, space_quota_bytes: '9223372036854775808' } }, { quotas: { ...quotas, monthly_credits: '01' } },
  { iat: iat - 0.5 }, { exp: iat }, { exp: exp + 1 }, { grace_until: exp - 1 }, { grace_until: grace + 1 },
])('rejects signed claims outside the account or API limits %j', async overrides => {
  expect(await verify(await sign(overrides))).toBeNull()
})
