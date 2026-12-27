import { expect, it } from 'bun:test'
import { accountSchemas } from '../src/contracts/account.ts'
import { confirmAndExchange, declineDevice, startBrowserLogin } from './auth-contract.ts'
import { createAuthApp, createAuthFixture, RouteRepository } from './auth-fixture.ts'
import { createFakeCloud } from './fake.ts'

const sendPath = '/auth/sms/code'
const verifyPath = '/auth/sms/verify'
const phone = '+12025550123'

it('declines a device without issuing a callback code or allowing approval in another tab', async () => {
  const { app, repository } = createAuthFixture()
  await declineDevice(app)
  const attempts = [...repository.attempts.values()]
  expect(attempts).toMatchObject([{ status: 'expired' }])
  expect(attempts[0]?.codeHash).toBeUndefined()
  expect(repository.devices.size).toBe(0)
})

it('requires registration consent, keeps a failed challenge retryable and separates device approval from login', async () => {
  const now = new Date()
  const { app } = createFakeCloud(now)
  for (const purpose of ['register', 'login']) {
    const { user_code, post, page } = await startBrowserLogin(app)
    const login = await (await page()).text()
    expect(login).toContain(`action="${sendPath}"`)
    expect(login).toContain('action="/auth/login"')
    expect(login).toContain(`value="${user_code}"`)
    const request = { phone, purpose, captcha: 'test' }
    const challenge = await post(sendPath, request)
    expect(challenge.status).toBe(200)
    const html = await challenge.text()
    expect(html).toContain(`action="${verifyPath}"`)
    expect(html).not.toContain(phone)
    expect(html).toContain('autocomplete="one-time-code"')
    expect(html.includes('name="confirm_registration" value="true" required')).toBe(purpose === 'register')
    const challenge_id = accountSchemas.VerifySms.shape.challenge_id.parse(html.match(/name="challenge_id" value="([^"]+)"/)?.[1])
    const fields = { challenge_id, purpose, code: '123456' }
    if (purpose === 'register') {
      const unconfirmed = await post(verifyPath, fields)
      expect(unconfirmed.status).toBe(400)
      expect(unconfirmed.headers.has('set-cookie')).toBe(false)
      const repeat = await post(sendPath, request)
      expect(repeat.status).toBe(429)
      expect(repeat.headers.get('Retry-After')).toBe('60')
      expect(await repeat.text()).toContain('60 秒后重试')
    }
    const verified = { ...fields, ...(purpose === 'register' ? { confirm_registration: 'true' } : {}) }
    const wrong = await post(verifyPath, { ...verified, code: '000000' })
    expect(wrong.status).toBe(401)
    expect(wrong.headers.has('set-cookie')).toBe(false)
    const retry = await wrong.text()
    expect(retry).toContain(challenge_id)
    expect(retry).not.toContain('value="000000"')
    const session = await post(verifyPath, verified)
    expect((await post(verifyPath, verified)).status).toBe(401)
    expect((await post('/auth/authorize', {})).status).toBe(401)
    await confirmAndExchange(app, user_code, session)
    now.setTime(now.getTime() + 60_000)
  }
})

it('rejects cross-origin forms and expired devices before sending or consuming a code', async () => {
  const now = new Date()
  const { app } = createFakeCloud(now)
  const { post } = await startBrowserLogin(app)
  const send = { phone, purpose: 'login', captcha: 'test' }
  const verify = { purpose: 'login', challenge_id: crypto.randomUUID(), code: '123456' }
  for (const path of [sendPath, verifyPath]) {
    expect((await post(path, {}, 'null')).status).toBe(403)
    expect((await post(path, {}, 'https://other.example.test')).status).toBe(403)
  }
  expect((await post(sendPath, { ...send, user_code: 'invalid' })).status).toBe(400)
  now.setTime(now.getTime() + 600_000)
  for (const response of [await post(sendPath, send), await post(verifyPath, verify)]) {
    expect(response.status).toBe(410)
    expect(response.headers.has('set-cookie')).toBe(false)
    expect(await response.text()).toContain('设备代码无效或已过期')
  }
})

it('retains password retry and login when SMS is absent or captcha delivery fails', async () => {
  const withoutSms = await startBrowserLogin(createAuthFixture().app)
  const passwordOnly = await (await withoutSms.page()).text()
  expect(passwordOnly).not.toContain(sendPath)
  expect(passwordOnly).toContain('SMS is temporarily unavailable')
  expect(passwordOnly).toContain('action="/auth/login"')
  let available = true
  const { app } = createAuthApp(new RouteRepository(), new Date(), {
    async send() { throw new Error('Unexpected send') },
    async verify() { throw new Error('Unexpected verification') },
  }, async ip => {
    if (!available) throw new Error('private provider details')
    expect(ip).toBe('192.0.2.1')
    return new Uint8Array([1, 2, 3])
  })
  const { post, page, user_code } = await startBrowserLogin(app)
  const image = await page()
  expect(image.headers.get('Content-Security-Policy')).toContain('img-src data:')
  expect(await image.text()).toContain('data:image/png;base64,AQID')
  const username = 'test@example.com'
  const wrong = await post('/auth/login', { username, password: 'wrong-password' })
  expect(wrong.status).toBe(401)
  expect(wrong.headers.has('set-cookie')).toBe(false)
  const retry = await wrong.text()
  expect(retry).toContain('<details open>')
  expect(retry).not.toContain('wrong-password')
  available = false
  const fallback = await (await page()).text()
  expect(fallback).not.toContain(sendPath)
  expect(fallback).not.toContain('private provider details')
  expect(fallback).toContain('action="/auth/login"')
  await confirmAndExchange(app, user_code, await post('/auth/login', { username, password: 'correct-password' }))
})
