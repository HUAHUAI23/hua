import { expect, it } from 'bun:test'
import { sql } from 'drizzle-orm'
import { uuidv7 } from '@hua/ids'
import { createAccount } from '../../api/test/billing-fixture.ts'
import { grantAccountAddon, grantMembershipPeriod } from '../../api/src/growth/periods.ts'
import { productForOrder, putProduct } from '../../api/src/growth/products.ts'
import { hasPostgres, upgrade, withDatabase } from '../../api/test/postgres.ts'
import { insertChannel, withGateway } from './gateway-db.ts'
import { loadGatewayConfig } from '../src/config.ts'
import { ModelAccess } from '../src/admission/access.ts'

it.skipIf(!hasPostgres)('admits only the configured tiers and notices a change made while the call waited', () => withDatabase(async db => {
  await upgrade(db)
  const priced = { provider: 'vendor', contextTokens: 1000, overheadTokens: 0 }
  const access = new ModelAccess(db, {
    media: new Map(), bucket: undefined, workerToken: undefined, origins: new Set(),
    models: new Map([
      ['basic', { ...priced, tiers: new Map([['free', 0], ['studio', 5]]) }],
      ['advanced', { ...priced, tiers: new Map([['studio', 5]]) }],
    ]),
  })
  const account = await createAccount(db)
  const entitlement = (model: string, taskKind = 'llm') =>
    db.transaction(tx => access.entitlement(tx, account, { model, provider: 'vendor', taskKind }))

  expect(await access.authorize(account, 'llm', 'basic'))
    .toEqual({ models: ['basic'], tier: 'free', concurrency: 1, priority: 0, entitlementVersion: 1n })
  for (const [kind, model] of [['llm', 'advanced'], ['llm', 'unlisted']] as const) {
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

it.skipIf(!hasPostgres)('lists and admits only media with storage, worker and live Ark routes, including at freeze', () => withGateway(async db => {
  await upgrade(db)
  const account = await createAccount(db)
  const model = 'image/volcengine/doubao-seedream-5-0-pro-260628'
  const config = loadGatewayConfig({
    HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: 'postgres://localhost/test', HUA_CLOUD_REDIS_URL: 'redis://localhost',
    HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test',
    HUA_CLOUD_CHANNEL_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
    HUA_CLOUD_GATEWAY_CONFIG: JSON.stringify({
      llm: { chat: { provider: 'local', context_tokens: 1000, overhead_tokens: 0, tiers: { free: 1 } } },
      media: { [model]: { provider: 'local', max: 17, tiers: { free: 2 } } },
      delivery: { origins: ['https://outputs.example.test'] },
    }),
    HUA_CLOUD_TEMP_BUCKET: JSON.stringify({
      endpoint: 'http://localhost:9000', public_url: 'https://media.example.test', bucket: 'temp', region: 'r',
      access_key_id: 'id', secret_access_key: 'secret',
    }),
    HUA_CLOUD_WORKER_TOKEN: 't'.repeat(32),
  })
  const access = new ModelAccess(db, config)
  const entitlement = () => db.transaction(tx => access.entitlement(tx, account, { model, provider: 'local', taskKind: 'image' }))
  const channel = uuidv7()
  await db.execute(insertChannel(channel))
  await db.execute(sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
    VALUES (${uuidv7()}, ${channel}, ${model}, '{}')`)
  expect(await access.listModels()).toEqual(['chat'])
  await expect(access.authorize(account, 'image', model)).rejects.toThrow('No enabled channel')
  await db.execute(sql`UPDATE gateway.platform_ai_channels SET format = 'volcengine-ark' WHERE channel_id = ${channel}`)
  expect(await access.listModels()).toEqual(['chat', model])
  expect((await access.authorize(account, 'image', model)).priority).toBe(2)
  await expect(access.authorize(account, 'video', model)).rejects.toThrow('not configured')
  expect(await entitlement()).toMatchObject({ tier: 'free' })
  for (const [change, message] of [
    [{ bucket: undefined }, 'storage'], [{ workerToken: undefined }, 'worker'], [{ origins: new Set<string>() }, 'origins'],
  ] as const) {
    const limited = new ModelAccess(db, { ...config, ...change })
    expect(await limited.listModels()).toEqual(['chat'])
    await expect(limited.authorize(account, 'image', model)).rejects.toThrow(message)
    expect((await limited.authorize(account, 'llm', 'chat')).priority).toBe(1)
  }
  await db.execute(sql`UPDATE gateway.platform_ai_channels SET enabled = false WHERE channel_id = ${channel}`)
  await expect(entitlement()).rejects.toThrow('No enabled channel')
  expect(await access.listModels()).toEqual(['chat'])
}))
