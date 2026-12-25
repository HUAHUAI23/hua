import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { OwnedMediaTask } from '../app.ts'
import { readBilled, type BilledRow } from '../billing/snapshot.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import { gatewaySchemas, type MediaTask } from '../contracts/http.ts'

type Row = BilledRow & { account_id: string; client_task_id: string; model_key: string; kind: string }

async function toOwnedMediaTask(
  accountId: string,
  result: NonNullable<Awaited<ReturnType<typeof readBilled<Row>>>>,
  delivered: (id: string) => Promise<MediaTask['outputs']>,
): Promise<OwnedMediaTask> {
  const { row, fields } = result
  return {
    accountId,
    paramsHash: row.params_hash,
    snapshot: gatewaySchemas.MediaTask.parse({
      ...fields,
      client_task_id: row.client_task_id,
      kind: row.kind,
      model: row.model_key,
      outputs: row.status === 'succeeded' ? await delivered(row.id) : [],
    }),
  }
}

/**
 * Read an accepted task by its original account and key, without inspecting inputs or resubmitting.
 * @param db - Gateway database.
 * @param api - Ledger reader for hold status and charged amounts.
 * @param accountId - Authenticated account identifier.
 * @param key - Client submission key (`client_task_id`).
 * @param delivered - Signed output resolver invoked only after settlement commits.
 * @returns Owned task snapshot, or `null` when absent.
 */
export async function findMediaTaskByKey(
  db: CloudDatabase,
  api: Pick<GatewayCloudApi<never>, 'lookup'>,
  accountId: string,
  key: string,
  delivered: (id: string) => Promise<MediaTask['outputs']>,
): Promise<OwnedMediaTask | null> {
  const result = await readBilled(api, 'media', accountId, async () => (await db.execute<Row>(sql`
    SELECT id, account_id, client_task_id, kind, model_key, status, error_code, encode(params_hash, 'hex') AS params_hash, usage
    FROM gateway.gateway_tasks WHERE account_id = ${accountId} AND client_task_id = ${key}`))[0])
  if (!result) return null
  return toOwnedMediaTask(accountId, result, delivered)
}

/**
 * Read an accepted task by its gateway task ID without inspecting inputs or resubmitting.
 * @param db - Gateway database.
 * @param api - Ledger reader for hold status and charged amounts.
 * @param id - Gateway task UUIDv7.
 * @param delivered - Signed output resolver invoked only for owned settled tasks.
 * @param accountId - Optional authenticated account filter rejecting cross-account reads before ledger lookup.
 * @returns Owned task snapshot, or `null` when missing or owned by another account.
 */
export async function findMediaTaskById(
  db: CloudDatabase,
  api: Pick<GatewayCloudApi<never>, 'lookup'>,
  id: string,
  delivered: (id: string) => Promise<MediaTask['outputs']>,
  accountId?: string,
): Promise<OwnedMediaTask | null> {
  const query = async () => (await db.execute<Row>(sql`
    SELECT id, account_id, client_task_id, kind, model_key, status, error_code, encode(params_hash, 'hex') AS params_hash, usage
    FROM gateway.gateway_tasks WHERE id = ${id}`))[0]
  const first = await query()
  if (!first || (accountId !== undefined && first.account_id !== accountId)) return null
  let initial: Row | undefined = first
  const result = await readBilled(api, 'media', first.account_id, async () => {
    if (initial) {
      const seen = initial
      initial = undefined
      return seen
    }
    return query()
  })
  if (!result) return null
  return toOwnedMediaTask(first.account_id, result, delivered)
}
