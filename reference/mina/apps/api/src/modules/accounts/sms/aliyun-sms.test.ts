import { describe, expect, spyOn, test } from 'bun:test'
import Dysmsapi, { SendSmsResponse, SendSmsResponseBody } from '@alicloud/dysmsapi20170525'
import Captcha, { VerifyIntelligentCaptchaResponse, VerifyIntelligentCaptchaResponseBody, VerifyIntelligentCaptchaResponseBodyResult } from '@alicloud/captcha20230305'
import { AliyunSmsCaptchaVerifier, AliyunSmsSender } from './aliyun-sms'

const credentials = { accessKeyId: 'test-key-id', accessKeySecret: 'test-secret' }

describe('official Aliyun SDK adapters', () => {
  test('sends the approved template with the expected variable, HTTPS and no automatic retries', async () => {
    const calls: unknown[] = []
    const spy = spyOn(Dysmsapi.prototype, 'sendSmsWithOptions').mockImplementation(async function (request, runtime) {
      calls.push({ request, runtime })
      return new SendSmsResponse({ body: new SendSmsResponseBody({ code: 'OK' }), statusCode: 200 })
    })
    try {
      const sender = new AliyunSmsSender({ ...credentials, signName: 'Test sign', templateCode: 'SMS_TEST' })
      await sender.send('+8613800138000', '001234')
      expect(calls).toMatchObject([{ request: { phoneNumbers: '13800138000', signName: 'Test sign', templateCode: 'SMS_TEST', templateParam: '{"code":"001234"}' }, runtime: { autoretry: false, maxAttempts: 1, connectTimeout: 5000, readTimeout: 10000 } }])
    } finally { spy.mockRestore() }
  })

  test('only OK activates a send and provider exceptions never expose request secrets', async () => {
    const spy = spyOn(Dysmsapi.prototype, 'sendSmsWithOptions')
    const sender = new AliyunSmsSender({ ...credentials, signName: 'Test sign', templateCode: 'SMS_TEST' })
    try {
      for (const code of [undefined, 'isv.BUSINESS_LIMIT_CONTROL']) {
        spy.mockResolvedValue(new SendSmsResponse({ body: new SendSmsResponseBody({ code }), statusCode: 200 }))
        await expect(sender.send('+8613800138000', '001234')).rejects.toThrow('SMS provider could not accept the request.')
      }
      spy.mockRejectedValue(new Error('signed request with secret and OTP 001234'))
      await expect(sender.send('+8613800138000', '001234')).rejects.toMatchObject({ message: 'SMS provider could not accept the request.' })
    } finally { spy.mockRestore() }
  })

  test('checks the server scene and explicit CAPTCHA result, failing closed on provider outages', async () => {
    const seen: unknown[] = []
    const spy = spyOn(Captcha.prototype, 'verifyIntelligentCaptchaWithOptions').mockImplementation(async (request) => {
      seen.push(request)
      return new VerifyIntelligentCaptchaResponse({ body: new VerifyIntelligentCaptchaResponseBody({ code: 'Success', result: new VerifyIntelligentCaptchaResponseBodyResult({ verifyResult: true }) }) })
    })
    try {
      const verifier = new AliyunSmsCaptchaVerifier({ ...credentials, sceneId: 'server-scene', region: 'cn' })
      expect(await verifier.verify('opaque-v3-proof')).toBe(true)
      expect(seen).toMatchObject([{ sceneId: 'server-scene', captchaVerifyParam: 'opaque-v3-proof' }])
      spy.mockResolvedValue(new VerifyIntelligentCaptchaResponse({ body: new VerifyIntelligentCaptchaResponseBody({ code: 'Success', result: new VerifyIntelligentCaptchaResponseBodyResult({ verifyResult: false }) }) }))
      expect(await verifier.verify('bad')).toBe(false)
      spy.mockRejectedValue(new Error('provider unavailable'))
      expect(await verifier.verify('opaque-v3-proof')).toBe(false)
    } finally { spy.mockRestore() }
  })

  test('retains only provider diagnostic identifiers from business responses and SDK exceptions', async () => {
    const spy = spyOn(Dysmsapi.prototype, 'sendSmsWithOptions')
    const sender = new AliyunSmsSender({ ...credentials, signName: 'Test sign', templateCode: 'SMS_TEST' })
    const requestId = '01A08A01-3054-554C-A00C-32FADE31E953'
    try {
      spy.mockResolvedValue(new SendSmsResponse({ body: new SendSmsResponseBody({ code: 'isv.SMS_SIGNATURE_ILLEGAL', requestId, message: 'secret signed payload 001234' }), statusCode: 200 }))
      await expect(sender.send('+8613800138000', '001234')).rejects.toMatchObject({ details: { providerStage: 'response', errorCode: 'isv.SMS_SIGNATURE_ILLEGAL', providerRequestId: requestId, providerHttpStatus: 200 } })
      spy.mockRejectedValue(Object.assign(new Error('secret signed payload 001234'), { code: 'Forbidden', requestId, statusCode: 403, data: { phone: '13800138000', code: '001234', accessKeySecret: 'test-secret' } }))
      try {
        await sender.send('+8613800138000', '001234')
        throw new Error('Expected SDK rejection')
      } catch (error) {
        expect(error).toMatchObject({ details: { providerStage: 'request', errorCode: 'Forbidden', providerRequestId: requestId, providerHttpStatus: 403 } })
        const output = JSON.stringify(error)
        for (const secret of ['001234', '13800138000', 'test-secret', 'signed payload']) expect(output).not.toContain(secret)
      }
    } finally { spy.mockRestore() }
  })
})
