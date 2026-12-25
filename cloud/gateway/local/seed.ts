/** Publishes the products, prices, payment channel, model channel and buckets the local services need. Repeatable. */
import { uuidv7 } from '@hua/ids'
import { AwsClient } from 'aws4fetch'
import { sql } from 'drizzle-orm'
import { loadConfig } from '../../api/src/config.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { putProduct } from '../../api/src/growth/products.ts'
import { AlipayGateway } from '../../api/src/payments/alipay/gateway.ts'
import { PaymentMethods } from '../../api/src/payments/methods.ts'
import { SecretBox } from '../../api/src/payments/secret-box.ts'
import { putPricingRule } from '../../api/src/pricing/admin.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { loadGatewayConfig } from '../src/config.ts'
import { OPENAI_CHAT_FORMAT } from '../src/llm/openai.ts'
import { bucketNames, storageSettings } from './storage.ts'

const { databaseUrl, paymentKeys, publicBaseUrl } = loadConfig()
if (!paymentKeys) throw new Error('HUA_CLOUD_PAYMENT_KEYS is required')
const { channelKeys } = loadGatewayConfig()
const { db, close } = createDatabase(databaseUrl)
const { merchant_id, credential } = await (await fetch(process.env.LOCAL_FAKES_URL + '/credential')).json()

const sale = { currency: 'CNY' as const, method_ids: ['alipay' as const], price_minor: '9900' }
const methods = new PaymentMethods({
  gateways: { alipay: new AlipayGateway() }, credentials: new Map([['local', credential]]),
  secrets: new SecretBox(paymentKeys.active, paymentKeys.keys), publicBaseUrl,
})
try {
  await db.transaction(async tx => {
    const [seeded] = await tx.execute(sql`SELECT 1 FROM growth.membership_plans WHERE product_key = 'studio'`)
    if (seeded) return
    await putProduct(tx, 'studio', { expected_version: '0', enabled: true, product: {
      ...sale, kind: 'membership', tier: 'studio', period_months: 1, features: [],
      quotas: { monthly_credits: '100000', concurrency: 3, space_quota_bytes: '0' },
    } })
    await putProduct(tx, 'credits', { expected_version: '0', enabled: true, product: { ...sale, kind: 'credit_top_up', credits: '5000' } })
    for (const metric of ['input_tokens', 'cached_tokens', 'output_tokens'] as const) {
      await putPricingRule(tx, 'chat-' + metric, { expected_version: '0', rule: {
        task_kind: 'llm', metric, provider: 'local', model: 'chat', tier: 'studio', unit: '1',
        unit_price: metric === 'output_tokens' ? '2' : '1', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
      } })
    }
  })

  // The simulated provider has new keys after every restart.
  await db.transaction(async tx => {
    const [latest] = await tx.execute<{ version: string }>(sql`
      SELECT coalesce(max(version), 0)::text AS version FROM payments.payment_methods WHERE method_key = 'alipay'`)
    await methods.put(tx, 'alipay', {
      provider: 'alipay', key_ref: 'local', merchant_id, expected_version: latest!.version, enabled: true,
    })
  })

  const channels = new PlatformChannels(db, new ChannelKeyring(channelKeys.active, channelKeys.keys))
  if (!(await channels.list()).length) {
    const { channelId } = await channels.create({
      upstream: 'https://llm.invalid/v1', format: OPENAI_CHAT_FORMAT, modelAliases: {}, weight: 1n,
    }, Buffer.from('local'))
    await db.execute(sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${channelId}, 'chat', '{"max_output_tokens": 4096}')`)
  }

  const { endpoint, region, accessKeyId, secretAccessKey } = storageSettings()
  const s3 = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3' })
  for (const bucket of bucketNames) {
    const response = await s3.fetch(`${endpoint}/${bucket}`, { method: 'PUT' })
    if (!response.ok && response.status !== 409) throw new Error(`Could not create bucket ${bucket}: ${response.status}`)
  }
  console.info('Local data is ready')
} finally {
  await close()
}
