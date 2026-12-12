import { describe, expect, test } from 'bun:test'
import { solveChallenge } from 'altcha-lib'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import { FakeSmsRepository } from '../../../test/doubles/accounts/fake-sms.repository'
import { createSmsScenario } from '../../../test/scenarios/sms-scenario'
import { AltchaCaptchaService } from './altcha-captcha'

const secret = 'altcha-test-secret-at-least-32-characters'
const client = { ipAddress: '203.0.113.1' }
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64')
describe('ALTCHA server enforcement', () => {
  test('a signed solution is bound to its IP and atomically single-use across verifier instances and encodings', async () => {
    const repository = new FakeSmsRepository()
    const first = new AltchaCaptchaService(repository, secret)
    const second = new AltchaCaptchaService(repository, secret)
    const challenge = await first.create(client)
    const solution = await solveChallenge({ challenge, deriveKey })
    expect(solution).not.toBeNull()
    const token = encode({ challenge, solution })
    expect(await first.verify(token, { ipAddress: '203.0.113.2' })).toBe(false)
    const results = await Promise.all([first.verify(token, client), second.verify(`${token}\n`, client)])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await first.verify(token, client)).toBe(false)
  })
  test('rejects forged, expired, unsigned and hostile high-cost inputs', async () => {
    const service = new AltchaCaptchaService(new FakeSmsRepository(), secret)
    const challenge = await service.create(client)
    const solution = await solveChallenge({ challenge, deriveKey })
    for (const altered of [
      { ...challenge, signature: '0'.repeat(64) },
      { parameters: challenge.parameters },
      { ...challenge, parameters: { ...challenge.parameters, expiresAt: Math.floor(Date.now() / 1000) - 1 } },
      { ...challenge, parameters: { ...challenge.parameters, cost: 999999999 } },
      { ...challenge, parameters: { ...challenge.parameters, keySignature: undefined } },
    ]) expect(await service.verify(encode({ challenge: altered, solution }), client)).toBe(false)
    expect(await service.verify('not-json', client)).toBe(false)
    expect(await service.verify('x'.repeat(5000), client)).toBe(false)
    expect(await service.verify(encode({ challenge, solution: { counter: 1, derivedKey: '0'.repeat(64) } }), client)).toBe(false)
  })
  test('SMS is not sent without server proof, and issuance itself is rate limited', async () => {
    const repository = new FakeSmsRepository()
    const captcha = new AltchaCaptchaService(repository, secret)
    const sms = createSmsScenario({ captcha })
    await expect(sms.service.sendCode({ phone: '+8613800138000', purpose: 'login' }, client)).rejects.toMatchObject({ code: 'SMS_CAPTCHA_INVALID' })
    await expect(sms.service.sendCode({ phone: '+8613800138000', purpose: 'login', captchaVerifyParam: 'browser-says-success' }, client)).rejects.toMatchObject({ code: 'SMS_CAPTCHA_INVALID' })
    expect(sms.sent).toHaveLength(0)
    const challenge = await captcha.create(client)
    const solution = await solveChallenge({ challenge, deriveKey })
    await sms.service.sendCode({ phone: '+8613800138000', purpose: 'login', captchaVerifyParam: encode({ challenge, solution }) }, client)
    expect(sms.sent).toHaveLength(1)
    for (let i = 1; i < 30; i++) await captcha.create(client)
    await expect(captcha.create(client)).rejects.toMatchObject({ status: 429 })
  })
})
