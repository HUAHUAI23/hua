import assert from 'node:assert/strict'
import { expect, it } from 'bun:test'
import { aliyunSms } from '../src/auth/aliyun-sms.ts'
import { PostgresAuthRepository } from '../src/auth/postgres-repository.ts'
import { captchaPng, smsCaptcha } from '../src/auth/sms-captcha.ts'
import { SmsService } from '../src/auth/sms.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { accounts, smsChallenges } from '../src/db/schema.ts'
import { clientHeaders, confirmAndExchange, startBrowserLogin } from './auth-contract.ts'
import { createAuthApp } from './auth-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const secret = Buffer.alloc(32, 7)

function simulatedCaptcha() {
  const records = new Map<string, string>()
  let answer = ''
  const captcha = smsCaptcha({
    async set(key, value, { EX }) {
      expect(EX).toBe(180)
      records.set(key, value)
      return 'OK'
    },
    async getDel(key) {
      const value = records.get(key)
      records.delete(key)
      return value ?? null
    },
  }, secret, value => {
    answer = value
    return captchaPng(value)
  })
  return { ...captcha, read: () => answer }
}

it('consumes each image once on its issuing address, including on an incorrect answer', async () => {
  const captcha = simulatedCaptcha()
  const ip = '192.0.2.1'
  const image = await captcha.issue(ip, 'a')
  expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const token = 'a.' + captcha.read()
  expect(await captcha.verify(token, '192.0.2.2')).toBe(false)
  expect(await captcha.verify('a.wrong', ip)).toBe(false)
  expect(await captcha.verify(token, ip)).toBe(false)
  await captcha.issue(ip, 'b')
  const fresh = 'b.' + captcha.read()
  expect(await captcha.verify(fresh, ip)).toBe(true)
  expect(await captcha.verify(fresh, ip)).toBe(false)
})

it.skipIf(!hasPostgres)('recovers from a SendSms timeout and authorizes the same free account after a fresh login', () => withDatabase(async db => {
  await upgrade(db)
  const now = new Date()
  const captcha = simulatedCaptcha()
  const deliveries: string[] = []
  const provider = aliyunSms({
    provider: 'aliyun', region: 'cn-shanghai', accessKeyId: 'test', accessKeySecret: 'test',
    signName: '测试', templateCode: 'SMS_123', secret,
  }, captcha.verify, async (_url, init) => {
    const body = new URLSearchParams(String(init.body))
    const code = body.get('TemplateParam')?.match(/"code":"(\d{6})"/)?.[1]
    assert(code)
    deliveries.push(code)
    if (deliveries.length === 1) throw new DOMException(String(init.body), 'TimeoutError')
    return Response.json({ Code: 'OK' })
  })
  const sms = new SmsService(db, provider, secret, () => new Date(now))
  const { app } = createAuthApp(new PostgresAuthRepository(db), now, sms, captcha.issue)
  const phone = '13900000000'
  for (const purpose of ['register', 'login']) {
    const { post, page, user_code } = await startBrowserLogin(app)
    const send = async () => {
      const login = await (await page()).text()
      const captcha_id = login.match(/name="captcha_id" value="([^"]+)"/)?.[1]
      assert(captcha_id)
      return post('/auth/sms/code', {
        phone: purpose === 'register' ? phone : '+86' + phone, purpose, captcha_id, captcha: captcha.read(),
      })
    }
    if (purpose === 'register') {
      const failed = await send()
      expect(failed.status).toBe(503)
      const html = await failed.text()
      expect(html).not.toContain(phone)
      expect(html).not.toContain('TemplateParam')
      expect(html).toContain('短信服务暂时不可用')
      expect(await db.select().from(smsChallenges)).toHaveLength(0)
      expect((await send()).status).toBe(429)
      expect(deliveries).toHaveLength(1)
    }
    now.setTime(now.getTime() + 60_000)
    const sent = await send()
    expect(sent.status).toBe(200)
    const challenge_id = (await sent.text()).match(/name="challenge_id" value="([^"]+)"/)?.[1]
    const code = deliveries.at(-1)
    assert(challenge_id && code)
    const session = await post('/auth/sms/verify', {
      challenge_id, code, purpose, ...(purpose === 'register' && { confirm_registration: 'true' }),
    })
    const tokens = await confirmAndExchange(app, user_code, session)
    const me = await app.request('/v1/me', { headers: { ...clientHeaders, Authorization: 'Bearer ' + tokens.access_token } })
    const profile = accountSchemas.CurrentAccount.parse(await me.json())
    expect(profile.membership.tier).toBe('free')
    expect(await db.select().from(accounts)).toMatchObject([{ id: profile.account.id, ownerUserId: profile.user.id }])
  }
  expect(deliveries).toHaveLength(3)
}))
