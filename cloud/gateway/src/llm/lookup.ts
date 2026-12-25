import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { OwnedChatCall } from '../app.ts'
import type { GatewayTransaction } from '../billing/reserve.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import { readBilled, type BilledRow } from '../billing/snapshot.ts'
import { gatewaySchemas } from '../contracts/http.ts'

/**
 * Read a chat call and its bill by the client's key. Never submits, charges or returns content.
 * @param db - Gateway database.
 * @param api - CLD-API ledger holding the bill.
 * @param accountId - Authenticated account. Another account's key is not found.
 * @param key - `Idempotency-Key` of the original request.
 * @returns The current snapshot, or null when the key was never accepted.
 */
export async function findChatCall(db: CloudDatabase, api: Pick<GatewayCloudApi<GatewayTransaction>, 'lookup'>,
  accountId: string, key: string): Promise<OwnedChatCall | null> {
  const read = async () => (await db.execute<BilledRow>(sql`
    SELECT id, status, error_code, encode(params_hash, 'hex') AS params_hash, usage
    FROM gateway.gateway_llm_calls WHERE account_id = ${accountId} AND client_call_id = ${key}`))[0]
  const result = await readBilled(api, 'llm', accountId, read)
  if (!result) return null
  const { row, fields } = result
  return { accountId, paramsHash: row.params_hash, snapshot: gatewaySchemas.ChatCall.parse(fields) }
}
