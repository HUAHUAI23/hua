import { expect, it } from 'bun:test'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { latestCatalog } from '../../api/src/catalog/latest.ts'
import { configuration } from '../../api/src/ops/configuration.ts'
import { hasPostgres, upgrade, withDatabase } from '../../api/test/postgres.ts'
import { migrateGateway } from '../src/db/migrate.ts'

const command = new URL('../../api/src/scripts/ops.ts', import.meta.url).pathname
const sale = { currency: 'CNY', method_ids: ['alipay'], price_minor: '1200' }
const price = {
  model: 'chat', provider: 'local', tier: 'studio', task_kind: 'llm', metric: 'input_tokens',
  unit: '1000', unit_price: '5', starts_at: '2026-01-01T00:00:00Z', ends_at: null,
}

it('rejects the example until the product owner supplies both prices and rates', async () => {
  const example = await Bun.file(new URL('../../deploy/ops.example.json', import.meta.url)).text()
  expect(configuration.safeParse(JSON.parse(example)).success).toBe(false)
  const priced = example.replaceAll('由产品负责人填写（分）', '1200')
  expect(configuration.safeParse(JSON.parse(priced)).success).toBe(false)
  expect(configuration.safeParse(JSON.parse(priced.replaceAll('由产品负责人填写（额度）', '2'))).success).toBe(true)
})

it.skipIf(!hasPostgres)('preflights, audits and repeats a server configuration without exposing credentials', () => withDatabase(async (db, url) => {
  await upgrade(db)
  await migrateGateway(db)
  const channel = uuidv7()
  const route = {
    enabled: true, upstream: 'https://vendor.invalid/v1', format: 'openai-chat', weight: '1', key_ref: 'first',
    models: { chat: { capabilities: { max_output_tokens: 4096 } } },
  }
  const input = {
    products: {
      studio: { enabled: true, product: {
        ...sale, kind: 'membership', tier: 'studio', features: [], period_months: 1,
        quotas: { monthly_credits: '500', concurrency: 2, space_quota_bytes: '0' },
      } },
      pack: { enabled: true, product: { ...sale, kind: 'credit_top_up', credits: '100' } },
      space: { enabled: false, product: { ...sale, kind: 'space_addon', period_months: 1, space_quota_bytes: '200' } },
    },
    pricing_rules: { input: price }, channels: { [channel]: route }, models: [{ id: 'chat', name: 'Chat', kind: 'llm' }],
  }
  const secret = randomBytes(24).toString('hex')
  const next = randomBytes(24).toString('hex')
  const keys = JSON.stringify({ first: secret, second: next })
  const dir = await mkdtemp(join(tmpdir(), 'hua-ops-'))
  const file = join(dir, 'config.json')
  const keyFile = join(dir, 'credentials.json')
  const signing = join(dir, 'catalog.json')
  const uploaded: string[] = []
  const storage = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      uploaded.push(await request.text())
      return new Response(null, { headers: { ETag: '"test"' } })
    },
  })
  const env = {
    HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: url, HUA_CLOUD_CATALOG_FILE: signing,
    HUA_CLOUD_CHANNEL_KEYS: JSON.stringify({ active: '1', keys: { '1': randomBytes(32).toString('base64') } }),
  }
  async function run(args: string[], stdin?: string, status = 0) {
    const child = Bun.spawn([process.execPath, command, 'config', ...args], {
      env, stdin: stdin ? Buffer.from(stdin) : 'ignore', stdout: 'pipe', stderr: 'pipe',
    })
    const output = await new Response(child.stdout).text() + await new Response(child.stderr).text()
    expect(output.includes(secret) || output.includes(next)).toBe(false)
    expect(await child.exited, output).toBe(status)
    return output
  }
  const audit = () => db.execute(sql`SELECT * FROM ops.admin_audit_events`)
  try {
    const { privateKey } = generateKeyPairSync('ed25519')
    await writeFile(signing, JSON.stringify({
      public_url: 'https://cdn.invalid', kid: 'catalog',
      private_key: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      storage: { endpoint: storage.url.origin, region: 'test', bucket: 'release', accessKeyId: 'local', secretAccessKey: 'test' },
    }))
    await writeFile(file, JSON.stringify(input))
    await writeFile(keyFile, keys)
    await run(['apply', file, '-'], keys.slice(0, -1), 1)
    await run(['apply', file], undefined, 1)
    expect(await run(['check', file, '-'], keys)).toContain('publishCatalog')
    expect(uploaded).toHaveLength(0)
    expect(await audit()).toHaveLength(0)
    expect(JSON.parse(await run(['show']))).toEqual({ products: [], pricing_rules: [], channels: [], models: null })

    expect(await run(['apply', file, keyFile])).toContain('putProduct')
    expect(uploaded).toEqual([JSON.stringify({ models: input.models })])
    expect(await latestCatalog(db, { kinds: ['models'], since: '0' })).toMatchObject([{ version: '1' }])
    expect(await run(['apply', file])).toContain('"changes": []')
    expect(uploaded).toHaveLength(1)
    expect(await audit()).toHaveLength(6)
    expect(JSON.parse(await run(['show']))).toMatchObject({ channels: [{ id: channel, version: '1', value: route }] })

    input.products.pack.product.price_minor = '200'
    await writeFile(file, JSON.stringify({ ...input, pricing_rules: { collision: price } }))
    expect(await run(['check', file], undefined, 1)).toContain('HUA_PRICING_CONFLICT')
    await run(['apply', file], undefined, 1)
    expect(await audit()).toHaveLength(6)
    route.key_ref = 'second'
    input.pricing_rules.input = { ...price, unit_price: '8' }
    await writeFile(file, JSON.stringify(input))
    expect(await run(['apply', file, '-'], keys)).toContain('"unit_price": "8"')
    await writeFile(file, JSON.stringify({ channels: { [channel]: { enabled: false } } }))
    await run(['apply', file])
    expect(await run(['apply', file])).toContain('"changes": []')
    const rows = await audit()
    expect(rows).toHaveLength(10)
    expect(JSON.stringify(rows)).not.toContain(secret)
    expect(JSON.stringify(rows)).not.toContain(next)
    expect([...await db.execute(sql`SELECT revision::text, enabled FROM gateway.platform_ai_channels ORDER BY revision`)])
      .toEqual([{ revision: '1', enabled: false }, { revision: '2', enabled: false }])
    expect([...await db.execute(sql`SELECT unit_price::text, superseded FROM billing.pricing_rules ORDER BY version`)])
      .toEqual([{ unit_price: '5', superseded: true }, { unit_price: '8', superseded: false }])
  } finally {
    await storage.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
}), 30_000)
