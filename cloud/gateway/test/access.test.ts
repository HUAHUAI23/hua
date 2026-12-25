import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { createAccount } from '../../api/test/billing-fixture.ts'
import { grantAccountAddon, grantMembershipPeriod } from '../../api/src/growth/periods.ts'
import { productForOrder, putProduct } from '../../api/src/growth/products.ts'
import { hasPostgres, upgrade, withDatabase } from '../../api/test/postgres.ts'
import { ModelAccess } from '../src/admission/access.ts'

it.skipIf(!hasPostgres)('admits only the configured tiers and notices a change made while the call waited', () => withDatabase(async db => {
  await upgrade(db)
  const priced = { provider: 'vendor', contextTokens: 1000, overheadTokens: 0 }
  const access = new ModelAccess(db, new Map([
    ['basic', { ...priced, tiers: new Map([['free', 0], ['studio', 5]]) }],
    ['advanced', { ...priced, tiers: new Map([['studio', 5]]) }],
  ]))
  const account = await createAccount(db)
  const entitlement = (model: string, taskKind = 'llm') =>
    db.transaction(tx => access.entitlement(tx, account, { model, provider: 'vendor', taskKind }))

  expect(await access.authorize(account, 'llm', 'basic'))
    .toEqual({ models: ['basic'], tier: 'free', concurrency: 1, priority: 0, entitlementVersion: 1n })
  for (const [kind, model] of [['llm', 'advanced'], ['llm', 'unlisted'], ['image', 'basic']] as const) {
    await expect(access.authorize(account, kind, model)).rejects.toMatchObject({ code: 'HUA_GW_NOT_ENTITLED' })
  }
  expect(await entitlement('basic')).toEqual({ tier: 'free', version: 1n })
  expect(await entitlement('advanced')).toBeNull()

  const sale = { currency: 'CNY' as const, method_ids: ['alipay' as const], price_minor: '9900', period_months: 1 }
  await db.transaction(async tx => {
    await putProduct(tx, 'studio', { expected_version: '0', enabled: true, product: {
      ...sale, kind: 'membership', tier: 'studio', features: [], quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '0' },
    } })
    await putProduct(tx, 'space', { expected_version: '0', enabled: true, product: { ...sale, kind: 'space_addon', space_quota_bytes: '1' } })
  })
  const buy = (id: string) => db.transaction(async tx => {
    const product = await productForOrder(tx, id, '1')
    const order = { accountId: account, source: { kind: 'order' as const, orderId: uuidv7() } }
    if (product.kind === 'membership') await grantMembershipPeriod(tx, { ...order, product })
    else if (product.kind === 'space_addon') await grantAccountAddon(tx, { ...order, product })
  })
  await buy('studio')
  const paid = await access.authorize(account, 'llm', 'advanced')
  expect(paid).toMatchObject({ tier: 'studio', concurrency: 3, priority: 5 })
  await buy('space')
  expect((await entitlement('advanced'))?.version).toBe(paid.entitlementVersion + 1n)
  expect(await entitlement('basic', 'image')).toBeNull()
}))
