import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hasPostgres } from '../../api/test/postgres.ts'
import { migrateGateway } from '../src/db/migrate.ts'
import { insertCall, insertChannel, insertTask, record, withGateway } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const duplicate = { cause: { code: '23505' } }
const invalid = { cause: { code: '23514' } }

postgres('reruns with the same gateway ledger and records, creating no other schema or tables', () => withGateway(async db => {
  const task = record()
  await db.execute(insertTask(task))
  const history = () => db.execute(sql`SELECT * FROM gateway.__drizzle_migrations ORDER BY id`)
  const before = await history()
  expect(before).toHaveLength(2)
  await migrateGateway(db)
  expect(await history()).toEqual(before)
  expect(await db.execute(sql`SELECT id FROM gateway.gateway_tasks`)).toMatchObject([{ id: task.id }])
  expect(await db.execute(sql`SELECT DISTINCT schemaname FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema')`)).toMatchObject([{ schemaname: 'gateway' }])
  expect(await db.execute(sql`SELECT nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('public', 'information_schema', 'gateway')`)).toHaveLength(0)
}))

postgres('scopes client keys by operation and account, protects holds and rejects non-metering usage', () => withGateway(async db => {
  const task = record()
  for (const insert of [insertTask, insertCall]) {
    await db.execute(insert(task))
    await expect(db.execute(insert({ ...task, id: uuidv7(), hold: uuidv7() })).execute()).rejects.toMatchObject(duplicate)
    await expect(db.execute(insert({ ...record(), hold: task.hold })).execute()).rejects.toMatchObject(duplicate)
    await db.execute(insert({ ...record(), client: task.client }))
    await expect(db.execute(insert({ ...record(), id: crypto.randomUUID() })).execute()).rejects.toMatchObject(invalid)
  }
  await db.execute(sql`UPDATE gateway.gateway_llm_calls SET usage = '{"input_tokens":"9223372036854775807"}'`)
  for (const usage of ['{"body":"1"}', '{"images":-1}', '{"calls":null}', '{"images":"9223372036854775808"}', '[]']) {
    await expect(db.execute(sql`UPDATE gateway.gateway_llm_calls SET usage = ${usage}::jsonb`).execute()).rejects.toMatchObject(invalid)
  }
  await expect(db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'streaming'`).execute()).rejects.toMatchObject(invalid)
  await expect(db.execute(sql`UPDATE gateway.gateway_llm_calls SET latency_ms = -1`).execute()).rejects.toMatchObject(invalid)
}))

postgres('pins channel revisions and scopes vendor receipts, routes, capabilities and protocol stats', () => withGateway(async db => {
  const channel = uuidv7()
  await db.execute(insertChannel(channel))
  await expect(db.execute(insertChannel(channel)).execute()).rejects.toMatchObject(duplicate)
  await db.execute(insertChannel(channel, 2))
  const task = record()
  await db.execute(insertTask(task))
  await db.execute(insertTask(record()))
  const bind = (revision: number) => sql`UPDATE gateway.gateway_tasks
    SET channel_id = ${channel}, channel_revision = ${revision}, provider_task_id = 'receipt'`
  await db.execute(sql`${bind(1)} WHERE id = ${task.id}`)
  await expect(db.execute(sql`${bind(2)} WHERE id <> ${task.id}`).execute()).rejects.toMatchObject(duplicate)
  await expect(db.execute(sql`DELETE FROM gateway.platform_ai_channels WHERE revision = 1`).execute())
    .rejects.toMatchObject({ cause: { code: '23503' } })
  for (const insert of [
    () => sql`INSERT INTO gateway.platform_ai_model_routes (id, channel_id, model_key, weight)
      VALUES (${uuidv7()}, ${channel}, 'sample', 0)`,
    () => sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${channel}, 'sample', '{}')`,
    () => sql`INSERT INTO gateway.ai_route_protocol_stats (id, channel_id, model_key, protocol)
      VALUES (${uuidv7()}, ${channel}, 'sample', 'chat')`,
  ]) {
    await db.execute(insert())
    await expect(db.execute(insert()).execute()).rejects.toMatchObject(duplicate)
  }
  await expect(db.execute(sql`UPDATE gateway.platform_ai_model_routes SET weight = -1`).execute()).rejects.toMatchObject(invalid)
}))

postgres('reserves a unique input slot before submission and binds only to its account and task key', () => withGateway(async db => {
  const task = record()
  const input = (slot: string, key: string) => sql`INSERT INTO gateway.gateway_temp_objects
    (id, account_id, client_task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at)
    VALUES (${uuidv7()}, ${task.account}, ${task.client}, 'input', ${slot}, ${key}, 'image/png', 'digest', 8, now())`
  await db.execute(input('first', 'key'))
  await expect(db.execute(input('second', 'key')).execute()).rejects.toMatchObject(duplicate)
  await expect(db.execute(input('first', 'other')).execute()).rejects.toMatchObject(duplicate)
  await db.execute(insertTask(task))
  for (const other of [{ ...record(), client: task.client }, { ...record(), account: task.account }]) {
    await db.execute(insertTask(other))
    await expect(db.execute(sql`UPDATE gateway.gateway_temp_objects SET task_id = ${other.id}`).execute())
      .rejects.toMatchObject({ cause: { code: '23503' } })
  }
  await db.execute(sql`UPDATE gateway.gateway_temp_objects SET task_id = ${task.id}`)
}))
