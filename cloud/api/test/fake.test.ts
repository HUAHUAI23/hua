import { expect, it } from 'bun:test'
import { client, cloudContract, registerBySms } from './cloud-contract.ts'
import { authContract, laptop, signIn } from './auth-contract.ts'
import { createFakeCloud } from './fake.ts'

authContract('Cloud fake', () => createFakeCloud().app)
cloudContract('Cloud fake', createFakeCloud)

it('switching accounts revokes only the previous session on the reused device', async () => {
  const { app } = createFakeCloud()
  const previous = client(app, (await signIn(app)).access_token)
  const kept = client(app, (await signIn(app, laptop)).access_token, laptop)
  const current = client(app, (await registerBySms(app)).access_token)
  expect((await previous.get('/me')).status).toBe(401)
  expect((await kept.get('/me')).status).toBe(200)
  expect((await current.get('/me')).status).toBe(200)
})

it('limits SMS per phone across purposes until the original cooldown ends', async () => {
  const now = new Date()
  const { app } = createFakeCloud(now)
  const send = (phone: string, purpose: string) => app.request('/auth/sms/code', {
    method: 'POST',
    headers: { Origin: 'https://cloud.example.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, purpose, captcha: 'test' }),
  })
  const phone = '+12025550123'
  expect((await send(phone, 'register')).status).toBe(200)
  expect((await send(phone, 'login')).status).toBe(429)
  expect((await send('+12025550124', 'register')).status).toBe(200)
  now.setTime(now.getTime() + 59_999)
  const limited = await send(phone, 'register')
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBe('1')
  now.setTime(now.getTime() + 1)
  expect((await send(phone, 'register')).status).toBe(200)
})
