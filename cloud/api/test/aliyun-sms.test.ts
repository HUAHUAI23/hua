import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { expect, it } from 'bun:test'
import { aliyunSms } from '../src/auth/aliyun-sms.ts'
import { loadConfig } from '../src/config.ts'

const env = {
  HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: 'postgres://localhost/test', HUA_CLOUD_REDIS_URL: 'redis://localhost',
  HUA_CLOUD_JWT_SECRET: 'x'.repeat(32), HUA_CLOUD_PUBLIC_URL: 'http://localhost:3100',
}
const settings = {
  provider: 'aliyun', region: 'cn-hangzhou', accessKeyId: 'test', accessKeySecret: 'test-secret',
  signName: '测试签名', templateCode: 'SMS_123', secret: Buffer.alloc(32, 1).toString('base64'),
}
const config = loadConfig({ ...env, HUA_CLOUD_SMS: JSON.stringify(settings) }).sms
assert(config)

it('disables absent SMS and reports only the setting name for partial or invalid configuration', () => {
  expect(loadConfig(env).sms).toBeUndefined()
  for (const invalid of ['test-secret', '{}', ...[
    { provider: 'fake' }, { region: 'cn-beijing' }, { secret: 'YQ==' }, { signName: '' }, { templateCode: undefined },
  ].map(fields => JSON.stringify({ ...settings, ...fields }))]) {
    expect(() => loadConfig({ ...env, HUA_CLOUD_SMS: invalid })).toThrow(/^Invalid Cloud API configuration for: HUA_CLOUD_SMS$/)
  }
})

it('signs a single mainland SendSms form with the original six digits', async () => {
  let request: Request | undefined
  const provider = aliyunSms(config, async () => true, async (url, init) => {
    request = new Request(url, init)
    return Response.json({ Code: 'OK' })
  })
  expect(provider.normalizePhone?.('13900000000')).toBe('+8613900000000')
  expect(provider.normalizePhone?.('+8613900000000')).toBe('+8613900000000')
  expect(() => provider.normalizePhone?.('+12025550123')).toThrow()
  await provider.send('+8613900000000', '001234')
  assert(request)
  expect(request.url).toBe('https://dysmsapi.aliyuncs.com/')
  expect(request.method).toBe('POST')
  expect(request.redirect).toBe('error')
  const body = await request.text()
  expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
    PhoneNumbers: '13900000000', SignName: settings.signName, TemplateCode: settings.templateCode,
    TemplateParam: '{"code":"001234"}', RegionId: settings.region,
  })
  const headers = request.headers
  expect(headers.get('x-acs-action')).toBe('SendSms')
  expect(headers.get('x-acs-version')).toBe('2017-05-25')
  const hash = createHash('sha256').update(body).digest('hex')
  expect(headers.get('x-acs-content-sha256')).toBe(hash)
  const names = ['content-type', 'host', 'x-acs-action', 'x-acs-content-sha256', 'x-acs-date', 'x-acs-signature-nonce', 'x-acs-version']
  const canonical = names.map(name => name + ':' + headers.get(name)).join('\n')
  const digest = createHash('sha256').update(`POST\n/\n\n${canonical}\n\n${names.join(';')}\n${hash}`).digest('hex')
  const signature = createHmac('sha256', settings.accessKeySecret).update('ACS3-HMAC-SHA256\n' + digest).digest('hex')
  expect(headers.get('authorization')).toBe(`ACS3-HMAC-SHA256 Credential=test,SignedHeaders=${names.join(';')},Signature=${signature}`)
})

it('redacts timeouts, transport errors, failed statuses and unconfirmed responses without retrying', async () => {
  for (const reply of [
    new DOMException('001234', 'TimeoutError'), new Error('13900000000'), new Response('001234'),
    Response.json({ Code: 'OK' }, { status: 500 }), Response.json({ Code: 'Rejected', Message: '13900000000' }),
  ]) {
    let calls = 0
    const provider = aliyunSms(config, async () => true, async () => {
      calls++
      if (reply instanceof Response) return reply
      throw reply
    })
    await expect(provider.send('+8613900000000', '001234')).rejects.toThrow(/^SMS delivery unavailable$/)
    expect(calls).toBe(1)
  }
})
