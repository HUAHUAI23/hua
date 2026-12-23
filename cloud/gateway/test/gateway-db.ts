import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { withDatabase } from '../../api/test/postgres.ts'
import { migrateGateway } from '../src/db/migrate.ts'

export function withGateway(run: (db: CloudDatabase) => Promise<void>) {
  return withDatabase(async db => {
    await migrateGateway(db)
    await run(db)
  })
}

export function record() {
  return { id: uuidv7(), account: uuidv7(), client: uuidv7(), hold: uuidv7() }
}

export function insertTask({ id, account, client, hold }: ReturnType<typeof record>) {
  return sql`INSERT INTO gateway.gateway_tasks
    (id, account_id, device_id, client_task_id, hold_id, kind, model_key, params_hash, prompt_len, price_version, status, next_check_at)
    VALUES (${id}, ${account}, ${uuidv7()}, ${client}, ${hold}, 'image', 'sample', 'digest', 8, '1', 'held', now())`
}

export function insertCall({ id, account, client, hold }: ReturnType<typeof record>) {
  return sql`INSERT INTO gateway.gateway_llm_calls
    (id, account_id, device_id, client_call_id, hold_id, model_key, params_hash, price_version, status, next_check_at)
    VALUES (${id}, ${account}, ${uuidv7()}, ${client}, ${hold}, 'sample', 'digest', '1', 'held', now())`
}

export function insertChannel(channel: string, revision = 1) {
  return sql`INSERT INTO gateway.platform_ai_channels
    (id, channel_id, revision, upstream, format, key_ciphertext, key_version, weight, enabled)
    VALUES (${uuidv7()}, ${channel}, ${revision}, 'sample', 'chat', 'sealed', 'v1', 1, true)`
}

/** Wait until another connection is blocked on a row held by this transaction. */
export async function waitForBlockedClaim(tx: Pick<CloudDatabase, 'execute'>) {
  const timeout = performance.now() + 2000
  while (true) {
    const blocked = await tx.execute(sql`
      SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)
    if (blocked.length) break
    if (performance.now() >= timeout) throw new Error('Claim did not wait for the row lock')
    await Bun.sleep(10)
  }
}
