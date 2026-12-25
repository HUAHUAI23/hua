import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hashOpaqueToken } from '../src/auth/crypto.ts'
import { createAdminApp, type AdminOperations } from '../src/ops/admin.ts'
import { OpsError, putSetting } from '../src/ops/commands.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

function setup(db: CloudDatabase, operations: Partial<AdminOperations>) {
  const finance = { id: uuidv7(), role: 'finance' } as const
  const publisher = { id: uuidv7(), role: 'publisher' } as const
  const app = createAdminApp(db, async hash => {
    if (hash === hashOpaqueToken('private-finance')) return finance
    if (hash === hashOpaqueToken('private-publisher')) return publisher
    return undefined
  }, operations)
  function request(path: string, role: string, internal: boolean, body?: object, key?: string) {
    return app.request('/v1/admin/' + path, {
      method: path.startsWith('payment-methods/') ? 'PUT' : 'POST',
      headers: {
        Authorization: 'Bearer private-' + role, 'Content-Type': 'application/json',
        'X-Forwarded-For': '127.0.0.1', 'X-Role': 'operator',
        ...(key && { 'Idempotency-Key': key }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }, { internal })
  }
  return { request, finance, publisher }
}

it.skipIf(!hasPostgres)('checks transport, operator and role before writing, audits outcomes without raw data', () => withDatabase(async db => {
  await upgrade(db)
  const { request, finance, publisher } = setup(db, {
    async putPaymentMethod(tx, id, data) {
      const result = await putSetting(tx, id, data.expected_version, { enabled: data.enabled })
      if (!data.enabled) throw new Error(data.key_ref)
      return { ...result, ...data }
    },
  })
  const input = { expected_version: '0', enabled: true, provider: 'alipay', merchant_id: 'private-id', key_ref: 'private-ref' }
  const path = 'payment-methods/private-channel'
  expect((await request(path, 'finance', false, input)).status).toBe(403)
  expect((await request(path, 'unknown', true, input)).status).toBe(401)
  expect((await request(path, 'publisher', true, input)).status).toBe(403)
  expect((await request(path, 'finance', true, { ...input, secret: 'private-extra' })).status).toBe(400)
  const first = await request(path, 'finance', true, input)
  expect(await first.json()).toEqual({ version: '1', enabled: true, provider: 'alipay' })
  expect((await request(path, 'finance', true, input)).status).toBe(409)
  const failed = await request(path, 'finance', true, { ...input, expected_version: '1', enabled: false })
  expect(failed.status).toBe(500)
  expect(await failed.text()).not.toContain('private-')
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(1)
  const audit = await db.execute(sql`SELECT * FROM ops.admin_audit_events ORDER BY created_at, id`)
  expect(audit.map(row => row.status)).toEqual([403, 401, 403, 400, 200, 409, 500])
  expect(audit[2]?.actor_id).toBe(publisher.id)
  expect(audit[4]).toMatchObject({ actor_id: finance.id, operation: 'putPaymentMethod', version: '1',
    fields: ['enabled', 'provider', 'merchant_id', 'key_ref'] })
  expect(JSON.stringify(audit)).not.toContain('private-')
}))

it.skipIf(!hasPostgres)('replays the same release and rejects mismatched keys and unauthorized operations', () => withDatabase(async db => {
  await upgrade(db)
  let calls = 0
  const release = { platform: 'mac', arch: 'arm64', channel: 'beta', version: '1.0', minimum_version: '1.0',
    mandatory: false, notes: 'private-notes', artifact_ref: 'private-build' }
  const { request } = setup(db, {
    publishClient: {
      async prepare() { return async () => { calls++; return uuidv7() } },
      async read(_tx, ref) {
        return {
          ...release, url: 'https://example.test/' + ref, length: '1', sha256: 'a'.repeat(64),
          published_at: '2026-12-25T00:00:00Z', kid: 'test', signature: 'test',
        }
      },
    },
  })
  const path = 'client/releases'
  expect((await request(path, 'finance', true, release, 'same')).status).toBe(403)
  expect((await request(path, 'publisher', true, release)).status).toBe(400)
  const send = () => request(path, 'publisher', true, release, 'same')
  const [first, retry] = await Promise.all([send(), send()])
  expect(first.status).toBe(200)
  expect(await retry.json()).toEqual(await first.json())
  const conflict = await request(path, 'publisher', true, { ...release, notes: 'other' }, 'same')
  expect(conflict.status).toBe(409)
  expect(await conflict.json()).toMatchObject({ code: 'HUA_ADMIN_KEY_CONFLICT' })
  expect(calls).toBe(1)
  const audit = await db.execute(sql`SELECT * FROM ops.admin_audit_events WHERE status = 200`)
  expect(audit.map(r => r.client_version)).toEqual(['1.0', '1.0'])
  expect(JSON.stringify(audit)).not.toContain('private-')
}))

it.skipIf(!hasPostgres)('replays the original payment check by reference and includes the payment ID in the digest', () => withDatabase(async db => {
  await upgrade(db)
  const payment = { payment_id: uuidv7(), order_id: uuidv7(), status: 'unpaid' as 'unpaid' | 'paid' }
  const snapshots = new Map<string, typeof payment>()
  const { request } = setup(db, {
    syncPayment: {
      async prepare({ id }) {
        if (payment.payment_id !== id) throw new OpsError('HUA_PAYMENT_NOT_FOUND')
        const ref = uuidv7()
        snapshots.set(ref, { ...payment })
        return async () => ref
      },
      async read(_tx, ref) {
        const snapshot = snapshots.get(ref)
        if (!snapshot) throw new Error('Missing snapshot')
        return snapshot
      },
    },
  })
  const sync = (id: string) => request('payments/' + id + '/sync', 'finance', true, undefined, 'recheck')
  expect((await sync('invalid')).status).toBe(400)
  expect((await sync(uuidv7())).status).toBe(404)
  const first = await sync(payment.payment_id)
  expect(first.status).toBe(200)
  payment.status = 'paid'
  expect(await (await sync(payment.payment_id)).json()).toEqual({ ...payment, status: 'unpaid' })
  expect((await sync(uuidv7())).status).toBe(409)
  expect(snapshots.size).toBe(1)
}))
