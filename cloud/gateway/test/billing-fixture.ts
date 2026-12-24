import { uuidv7 } from '@hua/ids'
import { BillingGrants } from '../../api/src/billing/grant.ts'
import { BillingReserves } from '../../api/src/billing/reserve.ts'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { enqueueEvent } from '../../api/src/ops/events.ts'
import { createAccount, insertPaidTopUp, seedDefaultRules } from '../../api/test/billing-fixture.ts'
import { upgrade } from '../../api/test/postgres.ts'
import { digestGatewayRequest, type AdmittedChatInput, type AdmittedMediaTaskInput } from '../src/app.ts'
import { GatewayReservations, type ReservationServices } from '../src/billing/reserve.ts'
import { withGateway } from './gateway-db.ts'

function setup(db: CloudDatabase) {
  const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
  const access = { tier: 'free', version: 1n }
  const reserves = new BillingReserves({ entitlement: async () => access, enqueueEvent })
  const services: ReservationServices = {
    db,
    api: reserves,
    llmBilling: model => {
      if (model === 'vision') return { provider: 'fake', contextTokens: 1000, overheadTokens: 0,
        images: { tokensPerImage: 100, maxImages: 2, maxEdge: 3, maxBytes: 1000 } }
      return model === 'chat' ? { provider: 'fake', contextTokens: 20, overheadTokens: 0 } : undefined
    },
    mediaBilling: (kind, model) => {
      if (model === 'unlisted') return undefined
      return { provider: model === 'unpriced' ? 'other' : 'fake', param: kind === 'image' ? 'n' : 'durationSeconds', max: 100,
        spec: model === 'tiered' ? { size: ['1K', '4K'], quality: ['low', 'high'] } : {} }
    },
    bindInputs: async () => { throw new Error('Unexpected inputs') },
  }
  const topUp = async (account: string, credits: string) => {
    const orderId = await insertPaidTopUp(db, account, credits)
    await db.transaction(tx => grants.grant(tx, account, { kind: 'top_up', orderId }))
  }
  const account = async (credits: string) => {
    const id = await createAccount(db)
    await topUp(id, credits)
    return id
  }
  return { access, services, gateway: new GatewayReservations(services), account, topUp }
}

/** Real CLD-API ledger and gateway tables. One image costs 1 credit, an input token 2 and any other token 1. */
export function withBilling(run: (db: CloudDatabase, fixture: ReturnType<typeof setup>) => Promise<void>) {
  return withGateway(async db => {
    await upgrade(db)
    await seedDefaultRules(db)
    await run(db, setup(db))
  })
}

function caller(accountId: string) {
  return {
    client: { accountId, deviceId: uuidv7(), platform: 'linux' as const, clientVersion: '1' },
    authorization: { models: ['sample'], tier: 'free', concurrency: 2, priority: 1, entitlementVersion: 1n },
    // The reservation never touches the concurrency slot.
    lease: { id: 'slot' } as AdmittedChatInput['lease'],
    signal: new AbortController().signal,
  }
}

export function images(accountId: string, key: string, n: number, changes: Partial<AdmittedMediaTaskInput['request']> = {}): AdmittedMediaTaskInput {
  const request = {
    client_task_id: key, kind: 'image' as const, model: 'sample', params: { prompt: 'private prompt', n }, inputs: [], ...changes,
  }
  return { ...caller(accountId), request, paramsHash: digestGatewayRequest(request) }
}

export function chat(accountId: string, key: string, max_tokens = 10): AdmittedChatInput {
  const request = {
    model: 'chat', stream: true as const, max_tokens, messages: [{ role: 'user' as const, content: 'private prompt' }],
  }
  return { ...caller(accountId), idempotencyKey: key, request, paramsHash: digestGatewayRequest(request) }
}
