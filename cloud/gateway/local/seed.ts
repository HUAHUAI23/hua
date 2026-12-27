/** Provision the local services with the same server commands used after deployment. */
import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VOLCENGINE_ARK_FORMAT, VOLCENGINE_SEEDANCE_2_0_KEY, VOLCENGINE_SEEDREAM_5_PRO_KEY } from '@hua/provider-callers'
import { AwsClient } from 'aws4fetch'
import { sql } from 'drizzle-orm'
import { loadOpsDatabaseUrl } from '../../api/src/config.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { bucketNames, storageSettings } from './storage.ts'

const sale = { currency: 'CNY', method_ids: ['alipay'], price_minor: '9900' }
const media = [
  { model: VOLCENGINE_SEEDREAM_5_PRO_KEY, task_kind: 'image', metric: 'images', unit: '1', unit_price: '7' },
  { model: VOLCENGINE_SEEDANCE_2_0_KEY, task_kind: 'video', metric: 'milliseconds', unit: '1000', unit_price: '1' },
] as const
const settings = {
  products: {
    studio: { enabled: true, product: {
      ...sale, kind: 'membership', tier: 'studio', period_months: 1, features: [],
      quotas: { monthly_credits: '100000', concurrency: 3, space_quota_bytes: '0' },
    } },
    credits: { enabled: true, product: { ...sale, kind: 'credit_top_up', credits: '5000' } },
    space: { enabled: true, product: { ...sale, kind: 'space_addon', period_months: 1, space_quota_bytes: '1000' } },
  },
  pricing_rules: Object.fromEntries([
    ...['input_tokens', 'cached_tokens', 'output_tokens'].map(metric => ['chat-' + metric, {
      task_kind: 'llm', metric, provider: 'local', model: 'chat', tier: 'studio', unit: '1',
      unit_price: metric === 'output_tokens' ? '2' : '1', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
    }]),
    ...media.map(item => ['local-' + item.task_kind, {
      ...item, provider: 'local', tier: 'studio', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
    }]),
  ]),
  channels: {
    '019c0000-0000-7000-8000-000000000001': {
      enabled: true, upstream: 'https://llm.invalid/v1', format: 'openai-chat', weight: '1', key_ref: 'local',
      models: { chat: { capabilities: { max_output_tokens: 4096 } } },
    },
    '019c0000-0000-7000-8000-000000000002': {
      enabled: true, upstream: 'https://media.invalid/api/v3', format: VOLCENGINE_ARK_FORMAT, weight: '1', key_ref: 'local',
      models: Object.fromEntries(media.map(({ model }) => [model, { capabilities: { inputs: ['image', 'video', 'audio'] } }])),
    },
  },
  models: [{ id: 'chat', name: 'Local chat', kind: 'llm' }],
}

const storage = storageSettings()
const s3 = new AwsClient({ ...storage, service: 's3' })
for (const bucket of bucketNames) {
  const response = await s3.fetch(`${storage.endpoint}/${bucket}`, { method: 'PUT' })
  if (!response.ok && response.status !== 409) throw new Error(`Could not create bucket ${bucket}: ${response.status}`)
}

const dir = await mkdtemp(join(tmpdir(), 'seed-'))
async function file(name: string, value: object) {
  const path = join(dir, name)
  await writeFile(path, JSON.stringify(value), { mode: 0o600 })
  return path
}

async function ops(args: string[], env: Record<string, string>, stdin?: string) {
  const child = Bun.spawn([process.execPath, 'ops.js', ...args], {
    env: { ...process.env, ...env }, stdin: stdin ? Buffer.from(stdin) : 'ignore', stdout: 'inherit', stderr: 'inherit',
  })
  if (await child.exited !== 0) throw new Error('Local configuration failed')
}

try {
  const config = await file('config.json', settings)
  const { privateKey } = generateKeyPairSync('ed25519')
  const env = {
    HUA_CLOUD_CATALOG_FILE: await file('catalog.json', {
      kid: 'local', private_key: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      public_url: 'https://release.invalid', storage: { ...storage, bucket: 'release' },
    }),
  }
  const keys = JSON.stringify({ local: 'local' })
  await ops(['config', 'check', config, '-'], env, keys)
  await ops(['config', 'apply', config, '-'], env, keys)
  await ops(['config', 'apply', config], env)

  // The simulated payment provider has new keys after every restart.
  const { merchant_id, credential } = await (await fetch(process.env.LOCAL_FAKES_URL + '/credential')).json()
  const database = createDatabase(loadOpsDatabaseUrl())
  try {
    const [latest] = await database.db.execute<{ version: string }>(sql`
      SELECT coalesce(max(version), 0)::text AS version FROM payments.payment_methods WHERE method_key = 'alipay'`)
    const payment = await file('payment.json', {
      provider: 'alipay', key_ref: 'local', merchant_id, expected_version: latest!.version, enabled: true,
    })
    await ops(['put', 'payment-methods/alipay', payment], {
      HUA_CLOUD_PAYMENT_CREDENTIALS_FILE: await file('payment-keys.json', { local: credential }),
    })
  } finally {
    await database.close()
  }
  console.info('Local data is ready')
} finally {
  await rm(dir, { recursive: true, force: true })
}
