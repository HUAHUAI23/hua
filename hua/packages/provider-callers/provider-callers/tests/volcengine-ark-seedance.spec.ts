import { describe, expect, it } from 'vitest'
import { ConnectionIdSchema } from '@hua/contracts'
import { GenerationError } from '@hua/generation'
import { volcengineSeedance20Spec } from '@hua/model-catalog'
import { VolcengineArkSeedanceCaller, type ProviderCallContext, type ProviderTask } from '../src/index.ts'
import { baseUrl, cancellation, cancelled, id, item, queued, running } from './fixtures/volcengine-ark-seedance.ts'

const model = volcengineSeedance20Spec.key
const caller = new VolcengineArkSeedanceCaller(model, { GenerationError })
const task: ProviderTask = {
  model, mode: 'async', config: { params: { prompt: '海上日出' } }, media: [], pricingInput: {},
}

function replay(...replies: unknown[]) {
  const requests: Request[] = []
  const context: ProviderCallContext = {
    source: 'byok', connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002'),
    baseUrl, providerTaskId: id, submissionToken: 'local-only',
    transport: {
      async request(input, init) {
        requests.push(new Request(input, init))
        const reply = replies.shift()
        if (reply instanceof Error) throw reply
        return reply instanceof Response ? reply : Response.json(reply)
      },
    },
  }
  return { context, requests }
}

describe('Seedance cancellation', () => {
  it('checks the queue, cancels, and verifies the same task', async () => {
    const { context, requests } = replay(...cancellation)
    await caller.cancel(task, context)
    expect(requests.map(request => [request.method, request.url])).toEqual([
      ['GET', item], ['DELETE', item], ['GET', item],
    ])
  })

  it.each(['running', 'failed', 'succeeded', 'expired'])('does not delete a %s task', async status => {
    const { context, requests } = replay({ id, status })
    await expect(caller.cancel(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_UNSUPPORTED' })
    expect(requests.map(request => request.method)).toEqual(['GET'])
  })

  it('accepts an already cancelled task without deleting it', async () => {
    const { context, requests } = replay(cancelled)
    await caller.cancel(task, context)
    expect(requests).toHaveLength(1)
  })

  it.each([running, new Error('connection lost')])('rejects unconfirmed cancellation', async confirmation => {
    const { context } = replay(queued, {}, confirmation)
    await expect(caller.cancel(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_PROVIDER_RETRYABLE' })
  })
})
