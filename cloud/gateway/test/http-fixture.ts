import { spyOn } from 'bun:test'
import { account, device, start } from './cloud-api-contract.ts'
import { FakeCloudApi } from './fake-cloud-api.ts'
import { FakeGateway } from './fake-gateway.ts'
import type { Client } from './http-contract.ts'

export function fixture() {
  const api = new FakeCloudApi(new Date(start))
  const gateway = new FakeGateway(api, 60_000)
  const reserve = spyOn(api, 'reserve')
  const key = Bun.randomUUIDv7('hex', api.now.getTime())
  function client(accountId: string): Client {
    const token = crypto.randomUUID()
    const expiresAt = new Date('2027-02-01T00:00:00Z')
    api.sessions.set(token, { accountId, deviceId: device, expiresAt })
    api.access.set(accountId, {
      expiresAt, tier: 'free', concurrency: 2, priority: 1, entitlementVersion: 1n,
      models: { image: ['sample'], llm: ['chat'], video: ['movie'] },
    })
    api.credits.set(accountId, 100n)
    return (path, body, key) => gateway.fetch(new Request('https://gateway.invalid' + path, {
      headers: {
        Authorization: 'Bearer ' + token, 'X-Client-Platform': 'linux', 'X-Client-Version': '1',
        'X-Hua-Device-Id': device, 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }),
      },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
    }))
  }
  return {
    gateway, api, key, owner: client(account), other: client(Bun.randomUUIDv7()),
    counts: () => ({ reservations: reserve.mock.calls.length, submissions: gateway.submissions.length }),
    deliver: (id: string) => gateway.finish(id, 'succeeded'),
  }
}
