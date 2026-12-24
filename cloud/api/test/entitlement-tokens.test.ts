import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { createApiApp } from '../src/app.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { commerceSchemas } from '../src/contracts/commerce.ts'
import { SigningKeys } from '../src/growth/signing-keys.ts'
import { EntitlementTokens } from '../src/growth/tokens.ts'
import { grantAccountAddon, grantMembershipPeriod } from '../src/growth/periods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { clientHeaders, signIn } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { publishGrowthProducts } from './growth-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const day = 86_400
const box = () => new SecretBox('1', new Map([['1', crypto.getRandomValues(new Uint8Array(32))]]))
const unavailable = { code: 'HUA_ENTITLEMENT_SIGNING_UNAVAILABLE' }

/** Verify as a client that trusts exactly these keys and belongs to `owner`. */
async function verify(
  token: string, trusted: Awaited<ReturnType<SigningKeys['stage']>>[], owner: { userId: string; accountId: string }, now: Date,
) {
  const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet({ keys: trusted.map(key => ({ ...key })) }), {
    algorithms: ['EdDSA'], subject: owner.userId, currentDate: now,
  })
  const claims = commerceSchemas.EntitlementClaims.parse(payload)
  if (claims.account_id !== owner.accountId) throw new Error('Wrong account')
  expect(claims.kid).toBe(protectedHeader.kid!)
  return claims
}

it.skipIf(!hasPostgres)('returns signed live entitlements for the session account and never an unsigned body', () => withDatabase(async db => {
  await upgrade(db)
  const { membership, addon } = await publishGrowthProducts(db)
  const now = new Date('2028-01-31T10:00:00.750Z')
  const { auth, rateLimiter, repository } = createAuthFixture(now)
  const [owner] = repository.profiles.values()
  if (!owner) throw new Error('Missing test profile')
  const keys = new SigningKeys(box())
  const tokens = new EntitlementTokens(db, keys)
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    entitlements: { issue: profile => tokens.issue(profile, now) },
  })
  expect((await app.request('/v1/entitlements', { headers: clientHeaders })).status).toBe(401)
  const headers = { ...clientHeaders, Authorization: 'Bearer ' + (await signIn(app)).access_token }
  const get = () => app.request('/v1/entitlements', { headers })

  // A staged key is only being distributed. It must not sign yet.
  const trusted = [await keys.stage(db)]
  const rejected = await get()
  expect(rejected.status).toBe(503)
  expect(accountSchemas.ApiError.parse(await rejected.json())).toEqual({ ...unavailable, message: 'Request rejected', retryable: true })
  await keys.activate(db, trusted[0]!.kid)

  const read = async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return commerceSchemas.Entitlements.parse(await response.json()).token
  }
  const iat = Math.floor(now.getTime() / 1000)
  const free = await read()
  expect(await verify(free, trusted, owner, now)).toEqual({
    sub: owner.userId, account_id: owner.accountId, plan: 'free', features: [], kid: trusted[0]!.kid,
    quotas: { monthly_credits: '0', concurrency: 1, space_quota_bytes: '0' },
    iat, exp: iat + day, grace_until: iat + 8 * day,
  })

  await db.transaction(async tx => {
    const input = { accountId: owner.accountId, now }
    await grantMembershipPeriod(tx, { ...input, product: membership, source: { kind: 'order', orderId: uuidv7() } })
    await grantAccountAddon(tx, { ...input, product: addon, source: { kind: 'order', orderId: uuidv7() } })
  })
  const paid = await read()
  expect(await verify(paid, trusted, owner, now)).toMatchObject({
    plan: 'studio', features: ['video'],
    quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '9007199254741995' },
  })

  // Another account gets its own claims, and neither account accepts the other's token.
  const other = { userId: uuidv7(), accountId: uuidv7() }
  const foreign = await tokens.issue(other, now)
  expect(await verify(foreign, trusted, other, now)).toMatchObject({ plan: 'free', account_id: other.accountId })
  await expect(verify(foreign, trusted, owner, now)).rejects.toThrow()
  await expect(verify(paid, trusted, other, now)).rejects.toThrow()
  await expect(verify(foreign, trusted, { ...other, accountId: owner.accountId }, now)).rejects.toThrow('Wrong account')

  const [header, , signature] = paid.split('.')
  await expect(verify([header, free.split('.')[1], signature].join('.'), trusted, owner, now)).rejects.toThrow()
  await expect(verify(paid, [await keys.stage(db)], owner, now)).rejects.toThrow()
}))

it.skipIf(!hasPostgres)('rotates to a distributed key while tokens signed by the previous one stay verifiable', () => withDatabase(async db => {
  await upgrade(db)
  const keys = new SigningKeys(box())
  const tokens = new EntitlementTokens(db, keys)
  const owner = { userId: uuidv7(), accountId: uuidv7() }
  const now = new Date()
  await expect(tokens.issue(owner)).rejects.toMatchObject(unavailable)
  const first = await keys.stage(db)
  await keys.activate(db, first.kid)
  const second = await keys.stage(db)
  const old = await tokens.issue(owner)
  expect((await verify(old, [first], owner, now)).kid).toBe(first.kid)

  await keys.activate(db, second.kid)
  await keys.activate(db, second.kid)
  const fresh = await tokens.issue(owner)
  expect((await verify(fresh, [first, second], owner, now)).kid).toBe(second.kid)
  expect((await verify(old, [first, second], owner, now)).kid).toBe(first.kid)
  await expect(verify(fresh, [first], owner, now)).rejects.toThrow()
  await expect(keys.activate(db, first.kid)).rejects.toThrow('retired')
  await expect(keys.activate(db, uuidv7())).rejects.toThrow('Unknown')

  const [retired, active] = await keys.list(db)
  expect(retired).toMatchObject({ kid: first.kid, status: 'retired', publicKey: first })
  expect(active).toEqual({ kid: second.kid, status: 'active', trustedUntil: null, publicKey: second })
  const lastGrace = (await verify(old, [first], owner, now)).grace_until * 1000
  expect(retired!.trustedUntil!.getTime()).toBeGreaterThanOrEqual(lastGrace)

  // Concurrent rotations leave exactly one signer.
  const staged = [await keys.stage(db), await keys.stage(db)]
  await Promise.all(staged.map(key => keys.activate(db, key.kid)))
  expect((await keys.list(db)).filter(key => key.status === 'active')).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('stores private keys sealed and refuses to sign or switch when a key cannot be opened', () => withDatabase(async db => {
  await upgrade(db)
  const keys = new SigningKeys(box())
  const owner = { userId: uuidv7(), accountId: uuidv7() }
  const active = await keys.stage(db)
  await keys.activate(db, active.kid)
  const [row] = await db.execute<{ private_key_encrypted: Uint8Array }>(sql`
    SELECT private_key_encrypted FROM growth.entitlement_signing_keys`)
  expect(Buffer.from(row!.private_key_encrypted).toString('latin1')).not.toContain('"d"')

  // A process holding another deployment key can neither sign nor retire the working key.
  const stranger = new SigningKeys(box())
  await expect(new EntitlementTokens(db, stranger).issue(owner)).rejects.toMatchObject(unavailable)
  const unusable = await stranger.stage(db)
  await expect(keys.activate(db, unusable.kid)).rejects.toMatchObject(unavailable)
  expect((await keys.current(db)).kid).toBe(active.kid)

  await db.execute(sql`UPDATE growth.entitlement_signing_keys SET public_key = ${unusable.x} WHERE kid = ${active.kid}`)
  await expect(new EntitlementTokens(db, keys).issue(owner)).rejects.toMatchObject(unavailable)
}))
