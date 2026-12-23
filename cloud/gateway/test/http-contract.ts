import { describe, expect, it } from 'bun:test'
import { z } from 'zod'
import { gatewaySchemas } from '../src/contracts/http.ts'
import { output } from '../src/contracts/openapi.ts'

const published = JSON.parse(await Bun.file(output).text())
export type Client = (path: string, body?: object, key?: string) => Promise<Response>
type Scenario = {
  owner: Client
  other: Client
  key: string
  counts(): { reservations: number; submissions: number }
  deliver(id: string): Promise<void>
}

export async function readJson<Name extends keyof typeof gatewaySchemas>(response: Response, status: number, name: Name) {
  expect(response.status).toBe(status)
  expect(response.headers.get('content-type')).toContain('application/json')
  const body = await response.json()
  expect(z.fromJSONSchema(published.components.schemas[name]).parse(body)).toEqual(body)
  const parsed = gatewaySchemas[name].parse(body)
  expect(parsed).toEqual(body)
  return parsed as z.infer<(typeof gatewaySchemas)[Name]>
}

export function video(key: string) {
  return { client_task_id: key, kind: 'video', model: 'movie', params: { prompt: 'private prompt' }, inputs: [] }
}

/** A restarted caller knows only the original account and the persisted submission key. */
export function recoveryContract(name: string, setup: () => Scenario) {
  describe(name, () => {
    it('recovers a lost 202 by key, then polls the original ID through delivery without another write', async () => {
      const { owner, key, counts, deliver } = setup()
      const accepted = await owner('/v1/media/tasks', video(key), key)
      expect(accepted.status).toBe(202)
      const once = { reservations: 1, submissions: 1 }
      expect(counts()).toEqual(once)

      const byKey = '/v1/media/tasks/by-key/' + key
      const recovered = await readJson(await owner(byKey), 200, 'MediaTask')
      expect(recovered).toMatchObject({ client_task_id: key, status: 'running', billing: {
        state: 'held', charged_amount: null, usage: null,
      } })
      // Only the test observer sees the discarded response.
      expect(await readJson(accepted, 202, 'MediaTask')).toEqual(recovered)
      const poll = '/v1/media/tasks/' + recovered.id
      expect(await readJson(await owner(poll), 200, 'MediaTask')).toEqual(recovered)
      expect(counts()).toEqual(once)
      await deliver(recovered.id)
      const delivered = await readJson(await owner(poll), 200, 'MediaTask')
      expect(delivered).toMatchObject({ id: recovered.id, status: 'succeeded', billing: {
        state: 'settled', usage: { milliseconds: '5000' },
      } })
      expect(delivered.outputs[0]?.download_url).toMatch(/^https:\/\//)
      expect(await readJson(await owner(byKey), 200, 'MediaTask')).toEqual(delivered)
      expect(counts()).toEqual(once)
    })

    it('returns the same 404 before first delivery to the gateway and across accounts', async () => {
      const { owner, other, key, counts } = setup()
      const path = '/v1/media/tasks/by-key/' + key
      const missing = await readJson(await owner(path), 404, 'GatewayError')
      expect(missing.code).toBe('HUA_GW_NOT_FOUND')
      expect(missing.details).toBeUndefined()
      expect(counts()).toEqual({ reservations: 0, submissions: 0 })
      const task = await readJson(await owner('/v1/media/tasks', video(key), key), 202, 'MediaTask')
      const poll = '/v1/media/tasks/' + task.id
      for (const response of [await other(path), await other(poll), await other(poll + '/cancel', {})]) {
        expect(await readJson(response, 404, 'GatewayError')).toEqual(missing)
      }
      expect(await readJson(await owner(path), 200, 'MediaTask')).toEqual(task)
      expect(counts()).toEqual({ reservations: 1, submissions: 1 })
    })
  })
}
