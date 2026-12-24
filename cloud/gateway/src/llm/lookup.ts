import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { OwnedChatCall } from '../app.ts'
import type { GatewayTransaction } from '../billing/reserve.ts'
import type { GatewayCloudApi, Hold } from '../contracts/cloud-api.ts'
import { gatewaySchemas } from '../contracts/http.ts'

type Row = { id: string; status: string; error_code: string | null; params_hash: string; usage: unknown }

function billing(hold: Hold, usage: unknown) {
  const reservation = { held_amount: String(hold.H), price_version: String(hold.priceVersion) }
  switch (hold.status) {
    case 'held': return { ...reservation, state: 'held', charged_amount: null, usage: null }
    case 'settled': return { ...reservation, state: 'settled', charged_amount: String(hold.C), usage }
    case 'released': return { ...reservation, state: 'released', charged_amount: '0', usage: null }
    default: return hold satisfies never
  }
}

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
  const read = async () => (await db.execute<Row>(sql`
    SELECT id, status, error_code, encode(params_hash, 'hex') AS params_hash, usage
    FROM gateway.gateway_llm_calls WHERE account_id = ${accountId} AND client_call_id = ${key}`))[0]
  const seen = await read()
  if (!seen) return null
  const hold = await api.lookup(accountId, { kind: 'llm', id: seen.id })
  // The hold and the terminal status commit together, so a row read before that commit is stale.
  const row = hold?.status === 'held' ? seen : await read()
  if (!hold || !row) throw new Error('The accepted call lost its hold')
  const error = row.error_code ?? (row.status === 'reconciling' ? 'HUA_GW_OUTCOME_UNKNOWN' : null)
  return {
    accountId, paramsHash: row.params_hash,
    snapshot: gatewaySchemas.ChatCall.parse({
      id: row.id, status: row.status, billing: billing(hold, row.usage), ...(error && { error_code: error }),
    }),
  }
}
