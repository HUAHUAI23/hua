import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { OwnedMediaTask } from '../app.ts'
import { readBilled, type BilledRow } from '../billing/snapshot.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import { gatewaySchemas, type MediaTask } from '../contracts/http.ts'

type Row = BilledRow & { client_task_id: string; model_key: string; kind: string }

/** Read an accepted task by its original account and key, without inspecting inputs or resubmitting. */
export async function findMediaTaskByKey(db: CloudDatabase, api: Pick<GatewayCloudApi<never>, 'lookup'>,
  accountId: string, key: string, delivered: (id: string) => Promise<MediaTask['outputs']>): Promise<OwnedMediaTask | null> {
  const result = await readBilled(api, 'media', accountId, async () => (await db.execute<Row>(sql`
    SELECT id, client_task_id, kind, model_key, status, error_code, encode(params_hash, 'hex') AS params_hash, usage
    FROM gateway.gateway_tasks WHERE account_id = ${accountId} AND client_task_id = ${key}`))[0])
  if (!result) return null
  const { row, fields } = result
  return {
    accountId, paramsHash: row.params_hash,
    snapshot: gatewaySchemas.MediaTask.parse({
      ...fields, client_task_id: row.client_task_id, kind: row.kind, model: row.model_key,
      outputs: row.status === 'succeeded' ? await delivered(row.id) : [],
    }),
  }
}
