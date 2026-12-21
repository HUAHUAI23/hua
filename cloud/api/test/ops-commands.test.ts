import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { executeOnce, putSetting } from '../src/ops/commands.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('only one writer advances a setting version and prior versions remain intact', () => withDatabase(async db => {
  await upgrade(db)
  const write = (version: string) => db.transaction(tx => putSetting(tx, 'credits', version, { previous: version }))
  const race = await Promise.allSettled([write('0'), write('0')])
  expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  await expect(write('0')).rejects.toThrow('HUA_ADMIN_VERSION_CONFLICT')
  await expect(write('2')).rejects.toThrow('HUA_ADMIN_VERSION_CONFLICT')
  expect(await write('1')).toEqual({ version: '2' })
  await upgrade(db)
  const rows = await db.execute(sql`SELECT value FROM ops.platform_settings ORDER BY version`)
  expect([...rows]).toEqual([{ value: { previous: '0' } }, { value: { previous: '1' } }])
}))

it.skipIf(!hasPostgres)('serializes order retries before business checks and scopes keys by actor and operation', () => withDatabase(async db => {
  await upgrade(db)
  const command = {
    subjectId: uuidv7(), operation: 'createOrder', key: ' test-key ',
    request: { product_id: 'plan', product_version: '1' },
  } as const
  let calls = 0
  function run(overrides: Partial<Parameters<typeof executeOnce>[1]> = {}) {
    return db.transaction(tx => executeOnce(tx, { ...command, ...overrides }, async () => {
      calls++
      return uuidv7()
    }))
  }
  await expect(run({ key: ' ' })).rejects.toThrow('HUA_API_BAD_REQUEST')
  await expect(db.transaction(async tx => {
    await executeOnce(tx, command, async () => uuidv7())
    await putSetting(tx, 'rolled-back', '0', {})
    throw new Error('abort')
  })).rejects.toThrow('abort')
  expect(await db.execute(sql`SELECT * FROM ops.platform_settings`)).toHaveLength(0)
  const [a, b] = await Promise.all([run(), run({ key: 'test-key', request: { product_version: '1', product_id: 'plan' } })])
  expect(a).toBe(b)
  await expect(run({ request: { product_id: 'credits' } })).rejects.toThrow('HUA_ORDER_KEY_CONFLICT')
  expect(calls).toBe(1)
  expect(await run({ subjectId: uuidv7() })).not.toBe(a)
  expect(await run({ operation: 'cancelOrder' })).not.toBe(a)
}))
