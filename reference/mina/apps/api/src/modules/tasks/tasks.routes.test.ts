import { describe, expect, test } from 'bun:test'
import { TaskCostEstimateResponseSchema } from '@mina/contracts/modules/tasks'

import { createTestApp } from '../../test/app'

const readAuthToken = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'session' in value &&
    value.session &&
    typeof value.session === 'object' &&
    'token' in value.session &&
    typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `task-estimate-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `task_estimate_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

describe('task routes', () => {
  test('estimates task cost for the authenticated account without creating a task', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/tasks/estimate', {
      body: JSON.stringify({
        draft: {
          kind: 'video_generation',
          provider: 'dev',
          model: 'dev-video',
          prompt: '',
          params: {
            durationSeconds: 4,
            outputLastFrame: false,
            resolution: '720p',
          },
        },
        mediaCounts: {},
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(200)
    expect(TaskCostEstimateResponseSchema.parse(await response.json()).item).toMatchObject({
      billingMetric: 'duration_second',
      currency: 'credit',
      estimatedCost: 200,
      pricingKey: 'resolution:720p',
      provider: 'dev',
      taskKind: 'video_generation',
      unitPrice: 50,
      usageAmount: 4,
    })
  })

  test('requires authentication for task cost estimates', async () => {
    const response = await createTestApp().request('/api/tasks/estimate', {
      body: JSON.stringify({
        draft: {
          kind: 'image_generation',
          provider: 'dev',
          model: 'dev-image',
          prompt: 'image',
          params: {
            count: 1,
            size: '1024x1024',
          },
        },
      }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })

    expect(response.status).toBe(401)
  })

  test('rejects unbounded task estimate media counts before service allocation', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/tasks/estimate', {
      body: JSON.stringify({
        draft: {
          kind: 'image_generation',
          provider: 'dev',
          model: 'dev-image',
          prompt: 'image',
          params: {
            count: 1,
            size: '1024x1024',
          },
        },
        mediaCounts: {
          inputImages: 1_000_000,
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(400)
  })
})
