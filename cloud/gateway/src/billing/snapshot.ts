import type { CallRef, GatewayCloudApi, Hold } from '../contracts/cloud-api.ts'

export type BilledRow = { id: string; status: string; error_code: string | null; params_hash: string; usage: unknown }

function billing(hold: Hold, usage: unknown) {
  const reservation = { held_amount: String(hold.H), price_version: String(hold.priceVersion) }
  switch (hold.status) {
    case 'held': return { ...reservation, state: 'held', charged_amount: null, usage: null }
    case 'settled': return { ...reservation, state: 'settled', charged_amount: String(hold.C), usage }
    case 'released': return { ...reservation, state: 'released', charged_amount: '0', usage: null }
    default: return hold satisfies never
  }
}

/** Read the ledger after the record. If the hold closed between reads, refresh the status and usage too. */
export async function readBilled<T extends BilledRow>(api: Pick<GatewayCloudApi<never>, 'lookup'>,
  kind: CallRef['kind'], accountId: string, read: () => Promise<T | undefined>) {
  const seen = await read()
  if (!seen) return null
  const hold = await api.lookup(accountId, { kind, id: seen.id })
  const row = hold?.status === 'held' ? seen : await read()
  if (!hold || !row) throw new Error('The accepted call lost its hold')
  const error = row.error_code ?? (row.status === 'reconciling' ? 'HUA_GW_OUTCOME_UNKNOWN' : null)
  return {
    row,
    fields: { id: row.id, status: row.status, billing: billing(hold, row.usage), ...(error && { error_code: error }) },
  }
}
