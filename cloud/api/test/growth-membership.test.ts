import { describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { bunPasswordHasher, hashPassword } from '../src/auth/passwords.ts'
import { PostgresAuthRepository } from '../src/auth/postgres-repository.ts'
import { AuthService } from '../src/auth/service.ts'
import { BillingGrants, UnverifiedGrant } from '../src/billing/grant.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { commerceSchemas, type Plan } from '../src/contracts/commerce.ts'
import { domainEvent } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, passwordCredentials, users } from '../src/db/schema.ts'
import { addCalendarMonths, GrowthError, type MembershipView } from '../src/growth/entitlement.ts'
import {
  dueMembership,
  grantAccountAddon,
  grantMembershipPeriod,
  lockGrowthAccount,
  planAccountMembership,
  readAccountEntitlements,
  readMembership,
} from '../src/growth/periods.ts'
import { productForOrder, putProduct, saleProducts } from '../src/growth/products.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { clientHeaders, device, signIn } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { createAccount } from './billing-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const utc = (iso: string) => new Date(iso)

const baseProduct = {
  currency: 'CNY' as const,
  method_ids: ['alipay' as const, 'wechat' as const],
  price_minor: '3000',
}

const studioMonthly = {
  ...baseProduct,
  kind: 'membership' as const,
  tier: 'studio',
  period_months: 1,
  features: ['video'],
  quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '10737418240' },
}

const studioAnnual = {
  ...baseProduct,
  price_minor: '29900',
  kind: 'membership' as const,
  tier: 'studio',
  period_months: 12,
  features: ['video', 'priority'],
  quotas: { monthly_credits: '1200', concurrency: 5, space_quota_bytes: '21474836480' },
}

const proMonthly = {
  ...baseProduct,
  price_minor: '1500',
  kind: 'membership' as const,
  tier: 'pro',
  period_months: 1,
  features: ['image'],
  quotas: { monthly_credits: '300', concurrency: 2, space_quota_bytes: '5368709120' },
}

const largeAddon = {
  ...baseProduct,
  price_minor: '900',
  kind: 'space_addon' as const,
  period_months: 1,
  space_quota_bytes: '9007199254740995',
}

function adminPut(db: CloudDatabase) {
  const operatorId = uuidv7()
  const app = createAdminApp(db, async () => ({ id: operatorId, role: 'finance' }), { putProduct })
  return async (key: string, product: object, expected_version = '0', enabled = true) => {
    const response = await app.request('/v1/admin/products/' + key, {
      method: 'PUT',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ product, expected_version, enabled }),
    }, { internal: true })
    expect(response.status).toBe(200)
    return response.json() as Promise<{ version: string }>
  }
}

async function seedLiveUser(db: CloudDatabase, email: string, legacyTier = 'free') {
  const userId = uuidv7()
  const accountId = uuidv7()
  const passwordHash = await hashPassword('correct-password')
  await db.transaction(async tx => {
    await tx.insert(users).values({ id: userId, email, displayName: 'Growth User' })
    await tx.insert(passwordCredentials).values({ userId, passwordHash })
    await tx.insert(accounts).values({ id: accountId, ownerUserId: userId, kind: 'personal', membershipTier: legacyTier })
  })
  return { userId, accountId }
}

describe('HTTP /v1/me, /v1/membership, and /v1/membership/plans growth wiring', () => {
  it('enforces desktop session binding on /v1/membership and overrides legacy profile tier from growth', async () => {
    const { auth, rateLimiter, repository } = createAuthFixture()
    for (const profile of repository.profiles.values()) profile.membershipTier = 'stale-legacy-tier'

    let currentView: MembershipView = {
      tier: 'studio',
      starts_at: '2028-01-31T00:00:00.000Z',
      ends_at: '2028-02-29T00:00:00.000Z',
      next_grant_at: null,
      addons: [{
        product_id: 'space-pack',
        starts_at: '2028-02-01T00:00:00.000Z',
        ends_at: '2028-03-01T00:00:00.000Z',
        space_quota_bytes: '1073741824',
      }],
    }
    let failConflict = false

    const plans: Plan[] = [
      { ...studioMonthly, product_id: 'studio-monthly', version: '1' },
      { ...proMonthly, product_id: 'pro-monthly', version: '1' },
    ]
    const app = createApiApp({
      auth,
      rateLimiter,
      publicBaseUrl: 'https://cloud.example.test',
      secureCookies: true,
      clientIp: () => '192.0.2.10',
      listPlans: async () => plans,
      membership: async () => {
        if (failConflict) throw new GrowthError('HUA_ORDER_TIER_CONFLICT', 'Tier conflict')
        return currentView
      },
    })

    expect((await app.request('/v1/membership', { headers: clientHeaders })).status).toBe(401)
    const { access_token } = await signIn(app)
    const headers = { ...clientHeaders, Authorization: 'Bearer ' + access_token }
    expect((await app.request('/v1/membership', {
      headers: { ...headers, 'X-Hua-Device-Id': '019b0000-0000-7000-8000-000000000099' },
    })).status).toBe(401)

    const me = accountSchemas.CurrentAccount.parse(await (await app.request('/v1/me', { headers })).json())
    expect(me.membership.tier).toBe('studio')

    const membership = commerceSchemas.Membership.parse(await (await app.request('/v1/membership', { headers })).json())
    expect(membership).toEqual(currentView)

    const catalog = commerceSchemas.Plans.parse(await (await app.request('/v1/membership/plans', { headers })).json())
    expect(catalog.current_tier).toBe('studio')
    expect(catalog.renewable_product_ids).toEqual(['studio-monthly'])

    currentView = { tier: 'free', starts_at: null, ends_at: null, next_grant_at: null, addons: currentView.addons }
    const expiredMe = accountSchemas.CurrentAccount.parse(await (await app.request('/v1/me', { headers })).json())
    expect(expiredMe.membership.tier).toBe('free')
    const expiredCatalog = commerceSchemas.Plans.parse(await (await app.request('/v1/membership/plans', { headers })).json())
    expect(expiredCatalog.current_tier).toBe('free')
    expect(expiredCatalog.renewable_product_ids).toEqual([])

    failConflict = true
    const conflictResponse = await app.request('/v1/membership', { headers })
    expect(conflictResponse.status).toBe(409)
    expect(accountSchemas.ApiError.parse(await conflictResponse.json())).toEqual({
      code: 'HUA_ORDER_TIER_CONFLICT',
      message: 'Tier conflict',
      retryable: false,
    })

    failConflict = false
    expect((await app.request('/v1/devices/' + device.device_id + '/revoke', { method: 'POST', headers })).status).toBe(204)
    expect((await app.request('/v1/membership', { headers })).status).toBe(401)
  })
})

it.skipIf(!hasPostgres)('renews same-tier periods across leap-year month ends, rejects cross-tier orders, and updates /me on expiry', () => withDatabase(async db => {
  await upgrade(db)
  const put = adminPut(db)
  await put('studio-monthly', studioMonthly)
  await put('studio-annual', studioAnnual)
  await put('pro-monthly', proMonthly)

  let clock = utc('2028-01-31T10:00:00.000Z')
  const { accountId } = await seedLiveUser(db, 'test@example.com', 'free')
  const { rateLimiter } = createAuthFixture(clock)
  const auth = new AuthService(
    new PostgresAuthRepository(db),
    bunPasswordHasher,
    {
      publicBaseUrl: 'https://cloud.example.test',
      issuer: 'https://cloud.example.test',
      audience: 'hua-desktop',
      jwtSecret: crypto.getRandomValues(new Uint8Array(32)),
    },
    () => new Date(clock.getTime()),
  )
  const app = createApiApp({
    auth,
    rateLimiter,
    publicBaseUrl: 'https://cloud.example.test',
    secureCookies: true,
    clientIp: () => '192.0.2.20',
    listPlans: (after, limit) => saleProducts(db, { after, limit }),
    membership: id => readMembership(db, id, clock),
  })

  let headers = { ...clientHeaders, Authorization: 'Bearer ' + (await signIn(app)).access_token }
  const setClock = async (iso: string) => {
    clock = utc(iso)
    headers = { ...clientHeaders, Authorization: 'Bearer ' + (await signIn(app)).access_token }
  }
  const getMe = async () => {
    const response = await app.request('/v1/me', { headers })
    expect(response.status).toBe(200)
    return accountSchemas.CurrentAccount.parse(await response.json())
  }
  const getMembership = async () => {
    const response = await app.request('/v1/membership', { headers })
    expect(response.status).toBe(200)
    return commerceSchemas.Membership.parse(await response.json())
  }
  const getPlans = async () => {
    const response = await app.request('/v1/membership/plans', { headers })
    expect(response.status).toBe(200)
    return commerceSchemas.Plans.parse(await response.json())
  }

  expect((await getMe()).membership.tier).toBe('free')
  expect(await getMembership()).toEqual({ tier: 'free', starts_at: null, ends_at: null, next_grant_at: null, addons: [] })
  expect(await getPlans()).toMatchObject({ current_tier: 'free', renewable_product_ids: [] })

  const loadPlan = async (id: string) => {
    const product = await db.transaction(tx => productForOrder(tx, id, '1'))
    if (product.kind !== 'membership') throw new Error('Expected membership plan')
    return product
  }
  const monthlySnap = await loadPlan('studio-monthly')
  const annualSnap = await loadPlan('studio-annual')
  const proSnap = await loadPlan('pro-monthly')

  // First purchase on 2028-01-31 (leap year): starts immediately and ends 2028-02-29.
  const firstOrderId = uuidv7()
  const firstGrant = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: monthlySnap,
    source: { kind: 'order', orderId: firstOrderId },
    now: clock,
  }))
  expect(firstGrant).toMatchObject({
    kind: 'start',
    startsAt: utc('2028-01-31T10:00:00.000Z'),
    endsAt: utc('2028-02-29T10:00:00.000Z'),
    immediateGrant: true,
    created: true,
  })

  // Idempotent replay on same order returns the existing period; mismatched account or product fails with HUA_PAYMENT_MISMATCH.
  const replay = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: monthlySnap,
    source: { kind: 'order', orderId: firstOrderId },
    now: utc('2028-01-31T10:05:00.000Z'),
  }))
  expect(replay).toEqual({ ...firstGrant, created: false })
  await expect(db.transaction(tx => grantMembershipPeriod(tx, {
    accountId: uuidv7(),
    product: monthlySnap,
    source: { kind: 'order', orderId: firstOrderId },
    now: clock,
  }))).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })
  await expect(db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: annualSnap,
    source: { kind: 'order', orderId: firstOrderId },
    now: clock,
  }))).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })

  expect((await getMe()).membership.tier).toBe('studio')
  expect(await getMembership()).toEqual({
    tier: 'studio',
    starts_at: '2028-01-31T10:00:00.000Z',
    ends_at: '2028-02-29T10:00:00.000Z',
    next_grant_at: null,
    addons: [],
  })
  expect(await getPlans()).toMatchObject({
    current_tier: 'studio',
    renewable_product_ids: ['studio-annual', 'studio-monthly'],
  })

  // Cross-tier checkout and grant are both rejected with 409 HUA_ORDER_TIER_CONFLICT while studio is active.
  await setClock('2028-02-10T10:00:00.000Z')
  await expect(db.transaction(tx => planAccountMembership(tx, accountId, proSnap, clock)))
    .rejects.toMatchObject({ code: 'HUA_ORDER_TIER_CONFLICT', status: 409 })
  await expect(db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: proSnap,
    source: { kind: 'order', orderId: uuidv7() },
    now: clock,
  }))).rejects.toMatchObject({ code: 'HUA_ORDER_TIER_CONFLICT', status: 409 })

  // Same-tier annual renewal from 2028-02-29 (leap day) clamps to 2029-02-28 (non-leap year) and does not pre-grant.
  const renewal = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: annualSnap,
    source: { kind: 'order', orderId: uuidv7() },
    now: clock,
  }))
  expect(renewal).toMatchObject({
    kind: 'renew',
    startsAt: utc('2028-02-29T10:00:00.000Z'),
    endsAt: utc('2029-02-28T10:00:00.000Z'),
    immediateGrant: false,
    created: true,
  })
  expect(await getMembership()).toEqual({
    tier: 'studio',
    starts_at: '2028-01-31T10:00:00.000Z',
    ends_at: '2029-02-28T10:00:00.000Z',
    next_grant_at: '2028-02-29T10:00:00.000Z',
    addons: [],
  })

  // Active quotas remain pinned to studio-monthly until 2028-02-29T10:00:00.000Z, then transition to studio-annual.
  expect((await readAccountEntitlements(db, accountId, clock)).quotas.spaceQuotaBytes).toBe(10_737_418_240n)
  await setClock('2028-02-29T10:00:00.000Z')
  expect((await readAccountEntitlements(db, accountId, clock)).quotas.spaceQuotaBytes).toBe(21_474_836_480n)
  expect((await getMembership()).next_grant_at).toBe('2028-03-29T10:00:00.000Z')

  // Half-open [starts_at, ends_at) expiry boundary: active 1ms before end, free at exact end, and cross-tier purchase unlocks.
  await setClock('2029-02-28T09:59:59.999Z')
  expect((await getMe()).membership.tier).toBe('studio')
  clock = utc('2029-02-28T10:00:00.000Z')
  expect((await getMe()).membership.tier).toBe('free')
  expect(await getMembership()).toEqual({ tier: 'free', starts_at: null, ends_at: null, next_grant_at: null, addons: [] })
  expect(await getPlans()).toMatchObject({ current_tier: 'free', renewable_product_ids: [] })

  const switchedAfterExpiry = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: proSnap,
    source: { kind: 'order', orderId: uuidv7() },
    now: clock,
  }))
  expect(switchedAfterExpiry.kind).toBe('start')
  expect((await getMe()).membership.tier).toBe('pro')
}))

it.skipIf(!hasPostgres)('serializes concurrent same-tier renewals, stacks overlapping capacity add-ons, and isolates accounts', () => withDatabase(async db => {
  await upgrade(db)
  const put = adminPut(db)
  await put('studio-monthly', studioMonthly)
  await put('extra-space', largeAddon)

  const monthlySnap = await db.transaction(tx => productForOrder(tx, 'studio-monthly', '1'))
  const addonSnap = await db.transaction(tx => productForOrder(tx, 'extra-space', '1'))
  if (monthlySnap.kind !== 'membership' || addonSnap.kind !== 'space_addon') {
    throw new Error('Unexpected product snapshot kinds')
  }

  const accountA = uuidv7()
  const accountB = uuidv7()
  const t0 = utc('2027-01-31T00:00:00.000Z')

  // Two concurrent grants for a brand-new account must serialize under lockGrowthAccount into [Jan 31, Feb 28) and [Feb 28, Mar 28).
  const [g1, g2] = await Promise.all([
    db.transaction(tx => grantMembershipPeriod(tx, {
      accountId: accountA,
      product: monthlySnap,
      source: { kind: 'order', orderId: uuidv7() },
      now: t0,
    })),
    db.transaction(tx => grantMembershipPeriod(tx, {
      accountId: accountA,
      product: monthlySnap,
      source: { kind: 'gift', sourceId: uuidv7() },
      now: t0,
    })),
  ])
  const windows = [g1, g2]
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .map(item => ({ kind: item.kind, start: item.startsAt.toISOString(), end: item.endsAt.toISOString() }))
  expect(windows).toEqual([
    { kind: 'start', start: '2027-01-31T00:00:00.000Z', end: '2027-02-28T00:00:00.000Z' },
    { kind: 'renew', start: '2027-02-28T00:00:00.000Z', end: '2027-03-28T00:00:00.000Z' },
  ])

  // Overlapping add-ons stack on top of studio's quota and replay idempotently; add-ons on free accountB leave tier as free.
  const addonOrderId = uuidv7()
  const addonGiftId = uuidv7()
  await Promise.all([
    db.transaction(tx => grantAccountAddon(tx, {
      accountId: accountA,
      product: addonSnap,
      source: { kind: 'order', orderId: addonOrderId },
      now: t0,
    })),
    db.transaction(tx => grantAccountAddon(tx, {
      accountId: accountA,
      product: addonSnap,
      source: { kind: 'gift', sourceId: addonGiftId },
      now: utc('2027-02-10T00:00:00.000Z'),
    })),
    db.transaction(tx => grantAccountAddon(tx, {
      accountId: accountB,
      product: addonSnap,
      source: { kind: 'redeem', sourceId: uuidv7() },
      now: t0,
    })),
  ])

  const addonReplay = await db.transaction(tx => grantAccountAddon(tx, {
    accountId: accountA,
    product: addonSnap,
    source: { kind: 'order', orderId: addonOrderId },
    now: utc('2027-02-12T00:00:00.000Z'),
  }))
  expect(addonReplay.created).toBe(false)

  const stateA = await readAccountEntitlements(db, accountA, utc('2027-02-15T00:00:00.000Z'))
  expect(stateA.tier).toBe('studio')
  expect(stateA.quotas.spaceQuotaBytes).toBe(10_737_418_240n + 2n * 9_007_199_254_740_995n)
  expect(stateA.membership.addons).toHaveLength(2)

  const stateB = await readAccountEntitlements(db, accountB, utc('2027-02-15T00:00:00.000Z'))
  expect(stateB.tier).toBe('free')
  expect(stateB.quotas.spaceQuotaBytes).toBe(9_007_199_254_740_995n)
  expect(stateB.membership.addons).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('integrates dueMembership with BillingGrants across month-end anchors, queued renewals, and downtime catch-up', () => withDatabase(async db => {
  await upgrade(db)
  const put = adminPut(db)
  await put('studio-annual', studioAnnual)
  await put('studio-monthly', studioMonthly)

  const annualSnap = await db.transaction(tx => productForOrder(tx, 'studio-annual', '1'))
  const monthlySnap = await db.transaction(tx => productForOrder(tx, 'studio-monthly', '1'))
  if (annualSnap.kind !== 'membership' || monthlySnap.kind !== 'membership') {
    throw new Error('Expected membership snapshots')
  }

  let clock = utc('2027-01-31T08:00:00.000Z')
  const accountId = await createAccount(db)
  const otherAccount = await createAccount(db)
  const ledger = new BillingGrants({
    dueMembership: (tx, owner, source) => dueMembership(tx, owner, source, clock),
    async enqueueEvent(_tx, event) {
      domainEvent.parse(event)
    },
  })

  const annualPeriod = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: annualSnap,
    source: { kind: 'order', orderId: uuidv7() },
    now: clock,
  }))
  const queuedRenewal = await db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: monthlySnap,
    source: { kind: 'order', orderId: uuidv7() },
    now: clock,
  }))
  expect(queuedRenewal.startsAt.toISOString()).toBe('2028-01-31T08:00:00.000Z')

  const grantMonth = (periodId: string, month: number, owner = accountId) =>
    db.transaction(tx => ledger.grant(tx, owner, { kind: 'monthly', periodId, month }))

  // Month 1 of active annual period grants immediately; queued renewal refuses pre-grant; Month 2 not yet due.
  expect((await grantMonth(annualPeriod.periodId, 1)).balance).toBe(1200n)
  await expect(grantMonth(queuedRenewal.periodId, 1)).rejects.toThrow(UnverifiedGrant)
  await expect(grantMonth(annualPeriod.periodId, 2)).rejects.toThrow(UnverifiedGrant)
  await expect(grantMonth(annualPeriod.periodId, 1, otherAccount)).rejects.toThrow(UnverifiedGrant)

  // Short month February clamps to Feb 28; March restores the 31st anchor (March 28 is still too early).
  clock = utc('2027-02-28T07:59:59.999Z')
  await expect(grantMonth(annualPeriod.periodId, 2)).rejects.toThrow(UnverifiedGrant)
  clock = utc('2027-02-28T08:00:00.000Z')
  expect((await grantMonth(annualPeriod.periodId, 2)).balance).toBe(2400n)

  clock = utc('2027-03-28T08:00:00.000Z')
  await expect(grantMonth(annualPeriod.periodId, 3)).rejects.toThrow(UnverifiedGrant)
  clock = utc('2027-03-31T08:00:00.000Z')
  expect((await grantMonth(annualPeriod.periodId, 3)).balance).toBe(3600n)

  // Catch-up after the annual period ended still allows due months 4..12 once each, and now allows Month 1 of the renewal.
  clock = utc('2028-02-02T00:00:00.000Z')
  expect((await grantMonth(annualPeriod.periodId, 12)).balance).toBe(4800n)
  expect((await grantMonth(annualPeriod.periodId, 12)).balance).toBe(4800n)
  await expect(grantMonth(annualPeriod.periodId, 13)).rejects.toThrow(UnverifiedGrant)
  expect((await grantMonth(queuedRenewal.periodId, 1)).balance).toBe(5800n)
}))

async function waitForAdvisoryWaiters(db: CloudDatabase, expected: number): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const [row] = await db.execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)
    if ((row?.waiting ?? 0) >= expected) return
    await Bun.sleep(5)
  }
  throw new Error(`Timed out waiting for ${expected} blocked advisory lock waiter(s)`)
}

it.skipIf(!hasPostgres)('resolves post-lock clock_timestamp() so blocked default-clock renewals chain contiguously without tier conflict', () => withDatabase(async db => {
  await upgrade(db)
  const put = adminPut(db)
  await put('studio-monthly', studioMonthly)

  const monthlySnap = await db.transaction(tx => productForOrder(tx, 'studio-monthly', '1'))
  if (monthlySnap.kind !== 'membership') throw new Error('Expected membership snapshot')

  const accountId = await createAccount(db)
  let notifyHolderLocked!: () => void
  const holderLocked = new Promise<void>(resolve => {
    notifyHolderLocked = resolve
  })
  let releaseHolder!: () => void
  const holderGate = new Promise<void>(resolve => {
    releaseHolder = resolve
  })

  // Hold the account lock first so the second grant and checkout plan both enter before `now` is resolved and block on pg_advisory_xact_lock.
  const holderPromise = db.transaction(async tx => {
    await lockGrowthAccount(tx, accountId)
    notifyHolderLocked()
    await holderGate
    await Bun.sleep(25)
    return grantMembershipPeriod(tx, {
      accountId,
      product: monthlySnap,
      source: { kind: 'order', orderId: uuidv7() },
    })
  })

  await holderLocked

  const waiterGrantPromise = db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: monthlySnap,
    source: { kind: 'gift', sourceId: uuidv7() },
  }))
  const waiterPlanPromise = db.transaction(tx => planAccountMembership(tx, accountId, monthlySnap))

  await waitForAdvisoryWaiters(db, 2)
  releaseHolder()

  const [holderGrant, waiterGrant, waiterPlan] = await Promise.all([
    holderPromise,
    waiterGrantPromise,
    waiterPlanPromise,
  ])

  expect(holderGrant.kind).toBe('start')
  expect(holderGrant.immediateGrant).toBe(true)
  expect(holderGrant.created).toBe(true)
  expect(holderGrant.endsAt).toEqual(addCalendarMonths(holderGrant.startsAt, 1))

  expect(waiterGrant.kind).toBe('renew')
  expect(waiterGrant.immediateGrant).toBe(false)
  expect(waiterGrant.created).toBe(true)
  expect(waiterGrant.startsAt).toEqual(holderGrant.endsAt)
  expect(waiterGrant.endsAt).toEqual(addCalendarMonths(waiterGrant.startsAt, 1))

  expect(waiterPlan.kind).toBe('renew')
  expect(waiterPlan.immediateGrant).toBe(false)
  expect([holderGrant.endsAt.getTime(), waiterGrant.endsAt.getTime()]).toContain(waiterPlan.startsAt.getTime())

  // Default-clock reads and BillingGrants verification stay aligned with PostgreSQL clock_timestamp().
  const liveView = await readMembership(db, accountId)
  expect(liveView).toEqual({
    tier: 'studio',
    starts_at: holderGrant.startsAt.toISOString(),
    ends_at: waiterGrant.endsAt.toISOString(),
    next_grant_at: waiterGrant.startsAt.toISOString(),
    addons: [],
  })

  const ledger = new BillingGrants({
    dueMembership: (tx, owner, source) => dueMembership(tx, owner, source),
    async enqueueEvent(_tx, event) {
      domainEvent.parse(event)
    },
  })
  expect((await db.transaction(tx => ledger.grant(tx, accountId, {
    kind: 'monthly',
    periodId: holderGrant.periodId,
    month: 1,
  }))).balance).toBe(1000n)
  await expect(db.transaction(tx => ledger.grant(tx, accountId, {
    kind: 'monthly',
    periodId: waiterGrant.periodId,
    month: 1,
  }))).rejects.toThrow(UnverifiedGrant)

  // Uncoordinated default-clock burst across 20 new accounts x 3 concurrent same-tier grants (60 grants) must all chain cleanly.
  const burstAccounts = Array.from({ length: 20 }, () => uuidv7())
  await Promise.all(burstAccounts.map(async owner => {
    const grants = await Promise.all(Array.from({ length: 3 }, () =>
      db.transaction(tx => grantMembershipPeriod(tx, {
        accountId: owner,
        product: monthlySnap,
        source: { kind: 'order', orderId: uuidv7() },
      })),
    ))
    const ordered = [...grants].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    expect(ordered.map(item => item.kind)).toEqual(['start', 'renew', 'renew'])
    expect(ordered[1]!.startsAt).toEqual(ordered[0]!.endsAt)
    expect(ordered[2]!.startsAt).toEqual(ordered[1]!.endsAt)
  }))
}))

it.skipIf(!hasPostgres)('rejects tampered snapshot pricing fields and fails uniformly on corrupted persisted snapshots', () => withDatabase(async db => {
  await upgrade(db)
  const put = adminPut(db)
  await put('studio-monthly', studioMonthly)
  await put('extra-space', largeAddon)

  const monthlySnap = await db.transaction(tx => productForOrder(tx, 'studio-monthly', '1'))
  const addonSnap = await db.transaction(tx => productForOrder(tx, 'extra-space', '1'))
  if (monthlySnap.kind !== 'membership' || addonSnap.kind !== 'space_addon') {
    throw new Error('Unexpected product snapshot kinds')
  }

  const accountId = uuidv7()
  await expect(db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: { ...monthlySnap, price_minor: '1' },
    source: { kind: 'order', orderId: uuidv7() },
  }))).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })
  await expect(db.transaction(tx => grantMembershipPeriod(tx, {
    accountId,
    product: { ...monthlySnap, method_ids: ['alipay'] },
    source: { kind: 'order', orderId: uuidv7() },
  }))).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })
  await expect(db.transaction(tx => grantAccountAddon(tx, {
    accountId,
    product: { ...addonSnap, price_minor: '1' },
    source: { kind: 'order', orderId: uuidv7() },
  }))).rejects.toMatchObject({ code: 'HUA_PAYMENT_MISMATCH', status: 409 })

  // Corrupt persisted period or add-on snapshots throw in both entitlement reads and dueMembership instead of silently diverging.
  const [tierRow] = await db.execute<{ id: string }>(sql`SELECT id FROM growth.membership_tiers WHERE product_key = 'studio-monthly' AND version = 1`)
  const [addonRow] = await db.execute<{ id: string }>(sql`SELECT id FROM growth.addon_products WHERE product_key = 'extra-space' AND version = 1`)
  const corruptPeriodId = uuidv7()
  await db.execute(sql`
    INSERT INTO growth.membership_periods
      (id, account_id, tier_id, source, source_id, starts_at, ends_at, snapshot)
    VALUES (${corruptPeriodId}, ${accountId}, ${tierRow!.id}, 'gift', ${uuidv7()},
            '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z', '{}'::jsonb)`)

  await expect(readAccountEntitlements(db, accountId, utc('2027-01-15T00:00:00.000Z')))
    .rejects.toThrow(`Invalid persisted membership period snapshot: ${corruptPeriodId}`)
  await expect(dueMembership(db, accountId, { kind: 'monthly', periodId: corruptPeriodId, month: 1 }, utc('2027-01-15T00:00:00.000Z')))
    .rejects.toThrow(`Invalid persisted membership period snapshot: ${corruptPeriodId}`)

  const addonAccountId = uuidv7()
  const corruptAddonId = uuidv7()
  await db.execute(sql`
    INSERT INTO growth.account_addons
      (id, account_id, product_id, source, source_id, starts_at, ends_at, snapshot)
    VALUES (${corruptAddonId}, ${addonAccountId}, ${addonRow!.id}, 'gift', ${uuidv7()},
            '2027-01-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z', '{}'::jsonb)`)
  await expect(readAccountEntitlements(db, addonAccountId, utc('2027-01-15T00:00:00.000Z')))
    .rejects.toThrow(`Invalid persisted space add-on snapshot: ${corruptAddonId}`)
}))
