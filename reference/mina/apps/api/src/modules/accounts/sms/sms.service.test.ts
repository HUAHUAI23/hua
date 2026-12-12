import { describe, expect, test } from 'bun:test'
import { createSmsScenario } from '../../../test/scenarios/sms-scenario'
import { SmsService } from './sms.service'
import { SmsProviderError } from './sms-diagnostics'

const phone = '+8613800138000'
const client = { ipAddress: '203.0.113.1' }
const nextPhone = (index: number) => `+86139${index.toString().padStart(8, '0')}`

describe('SMS verification and abuse protection', () => {
  test('send diagnostics distinguish provider, activation and cleanup failures without recording secrets', async () => {
    for (const stage of ['provider_send', 'activate_challenge']) {
      const logs: Record<string, unknown>[] = []
      const s = createSmsScenario({ logger: { error(fields) { logs.push(fields) } } })
      if (stage === 'provider_send') {
        s.sender.send = async () => { throw new SmsProviderError({ errorCode: 'isv.SMS_SIGNATURE_ILLEGAL', providerStage: 'response', providerRequestId: '01A08A01-3054-554C-A00C-32FADE31E953' }) }
      } else {
        s.repository.activateChallenge = async () => { throw Object.assign(new Error('database connection includes password'), { code: 'ECONNRESET' }) }
        s.repository.deleteChallenge = async () => { throw Object.assign(new Error('database password must not be logged'), { code: '42P01' }) }
      }
      await expect(s.service.sendCode({ phone, purpose: 'login' }, client)).rejects.toMatchObject({ status: 503, code: 'SMS_SEND_FAILED' })
      expect(logs[0]).toMatchObject({ event: 'sms_send_failed', stage, errorCode: stage === 'provider_send' ? 'isv.SMS_SIGNATURE_ILLEGAL' : 'ECONNRESET' })
      if (stage === 'activate_challenge') expect(logs[1]).toMatchObject({ stage: 'delete_challenge', errorCode: '42P01' })
      const output = JSON.stringify(logs)
      expect(output).not.toContain(phone)
      expect(output).not.toContain('password')
      expect(output).not.toContain(s.config.secret)
      for (const sent of s.sent) expect(output).not.toContain(sent.code)
    }
  })

  test('generates six digits, stores only keyed hashes and consumes exactly once under concurrency', async () => {
    const s = createSmsScenario()
    const response = await s.service.sendCode({ phone, purpose: 'login' }, client)
    const code = s.sent[0]!.code
    expect(code).toMatch(/^\d{6}$/)
    expect(Object.keys(response).sort()).toEqual(['challengeId', 'expiresInSeconds', 'retryAfterSeconds'])
    const stored = [...s.repository.challenges.values()][0]!
    expect(stored.codeHash).toHaveLength(64)
    expect(stored.codeHash).not.toBe(code)
    expect(JSON.stringify([...s.repository.challenges])).not.toContain(phone)
    const results = await Promise.allSettled(Array.from({ length: 8 }, () =>
      s.service.verifyCode({ phone, code, challengeId: response.challengeId }, 'login', client)))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(s.repository.challenges.size).toBe(0)
  })

  test('one phone cooldown spans formatting, purposes, IPs and service instances', async () => {
    const s = createSmsScenario()
    const second = new SmsService(s.repository, s.sender, s.config, undefined, s.now)
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
      (i % 2 ? s.service : second).sendCode({ phone: i % 2 ? phone : phone.slice(3), purpose: i % 2 ? 'register' : 'login' }, { ipAddress: `203.0.113.${i}` })))
    expect(s.sent).toHaveLength(1)
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected').every((result) => result.reason.status === 429)).toBe(true)
    s.advance(60)
    await second.sendCode({ phone, purpose: 'login' }, client)
    expect(s.sent).toHaveLength(2)
  })

  test('old challenges are invalid after resending, and codes cannot cross purposes or phone numbers', async () => {
    const s = createSmsScenario()
    const first = await s.service.sendCode({ phone, purpose: 'register' }, client)
    const firstInput = { phone, code: s.sent[0]!.code, challengeId: first.challengeId }
    await expect(s.service.verifyCode(firstInput, 'login', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    await expect(s.service.verifyCode({ ...firstInput, phone: nextPhone(1) }, 'register', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    s.advance(60)
    const second = await s.service.sendCode({ phone, purpose: 'register' }, client)
    await expect(s.service.verifyCode(firstInput, 'register', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    await s.service.verifyCode({ phone, code: s.sent[1]!.code, challengeId: second.challengeId }, 'register', client)
  })

  test('expires at the TTL boundary and locks after five wrong guesses', async () => {
    for (const expired of [true, false]) {
      const s = createSmsScenario()
      const challenge = await s.service.sendCode({ phone, purpose: 'login' }, client)
      const input = { phone, code: s.sent[0]!.code, challengeId: challenge.challengeId }
      if (expired) s.advance(300)
      else {
        const wrong = input.code === '111111' ? '222222' : '111111'
        await Promise.all(Array.from({ length: 5 }, () => expect(s.service.verifyCode({ ...input, code: wrong }, 'login', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })))
      }
      await expect(s.service.verifyCode(input, 'login', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    }
  })

  test('applies IP, phone and global quotas before calling the provider', async () => {
    const cases = [
      { config: { ipHourlyLimit: 1 }, first: phone, next: nextPhone(1), client },
      { config: { ipDailyLimit: 1 }, first: phone, next: nextPhone(1), client },
      { config: { phoneHourlyLimit: 1 }, first: phone, next: phone, client: { ipAddress: '203.0.113.2' } },
      { config: { phoneDailyLimit: 1 }, first: phone, next: phone, client: { ipAddress: '203.0.113.2' } },
      { config: { globalDailyLimit: 1 }, first: phone, next: nextPhone(1), client: { ipAddress: '203.0.113.2' } },
    ]
    for (const item of cases) {
      const s = createSmsScenario({ config: item.config })
      await s.service.sendCode({ phone: item.first, purpose: 'login' }, client)
      s.advance(60)
      await expect(s.service.sendCode({ phone: item.next, purpose: 'login' }, item.client)).rejects.toMatchObject({ status: 429 })
      expect(s.sent).toHaveLength(1)
    }
  })

  test('missing IPs share a rate limit instead of bypassing it', async () => {
    const s = createSmsScenario({ config: { ipHourlyLimit: 1 } })
    await s.service.sendCode({ phone, purpose: 'login' }, {})
    await expect(s.service.sendCode({ phone: nextPhone(1), purpose: 'login' }, {})).rejects.toMatchObject({ status: 429 })
    expect(s.sent).toHaveLength(1)
  })

  test('pending and failed sends never activate a code, and timeouts retain quotas without leaking errors', async () => {
    const s = createSmsScenario()
    let fail!: () => void
    s.sender.send = async (phone, code) => {
      s.sent.push({ phone, code })
      await new Promise<void>((_, reject) => { fail = () => reject(new Error(`secret-provider-request:${code}`)) })
    }
    const pending = s.service.sendCode({ phone, purpose: 'login' }, client)
    while (!s.sent.length) await Promise.resolve()
    const row = [...s.repository.challenges.values()][0]!
    await expect(s.service.verifyCode({ phone, code: s.sent[0]!.code, challengeId: row.id }, 'login', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    fail()
    await expect(pending).rejects.toMatchObject({ status: 503, message: 'SMS could not be sent. Please try again later.' })
    expect(s.repository.challenges.size).toBe(0)
    await expect(s.service.sendCode({ phone, purpose: 'login' }, client)).rejects.toMatchObject({ status: 429 })
  })

  test('CAPTCHA is checked on the server, failures block sending, and accepted tokens cannot be reused', async () => {
    const verified: string[] = []
    const s = createSmsScenario({ captcha: { async verify(token) { verified.push(token); return token === 'valid-captcha' } } })
    await expect(s.service.sendCode({ phone, purpose: 'login' }, client)).rejects.toMatchObject({ code: 'SMS_CAPTCHA_INVALID' })
    await expect(s.service.sendCode({ phone, purpose: 'login', captchaVerifyParam: 'invalid' }, client)).rejects.toMatchObject({ code: 'SMS_CAPTCHA_INVALID' })
    expect(s.sent).toHaveLength(0)
    await s.service.sendCode({ phone, purpose: 'login', captchaVerifyParam: 'valid-captcha' }, client)
    await expect(s.service.sendCode({ phone: nextPhone(1), purpose: 'login', captchaVerifyParam: 'valid-captcha' }, { ipAddress: '203.0.113.2' })).rejects.toMatchObject({ status: 429 })
    expect(s.sent).toHaveLength(1)
    expect(verified).toEqual(['invalid', 'valid-captcha', 'valid-captcha'])
  })

  test('guesses with arbitrary challenge IDs still exhaust the verification rate limit', async () => {
    const s = createSmsScenario()
    for (let i = 0; i < 15; i++) {
      await expect(s.service.verifyCode({ phone, code: '123456', challengeId: crypto.randomUUID() }, 'login', client)).rejects.toMatchObject({ code: 'SMS_CODE_INVALID' })
    }
    await expect(s.service.verifyCode({ phone, code: '123456', challengeId: crypto.randomUUID() }, 'login', client)).rejects.toMatchObject({ status: 429 })
  })
})
