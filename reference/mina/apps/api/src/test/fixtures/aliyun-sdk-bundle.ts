import assert from 'node:assert/strict'
import { AliyunSmsCaptchaVerifier, AliyunSmsSender } from '../../modules/accounts/sms/aliyun-sms'

// Exercise the actual SDK transport and model conversion with synthetic
// credentials. No request leaves this loopback server, including in binaries.
const calls: Array<{ action: string | null; parameters: Record<string, string> }> = []
let failSms = false
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const action = request.headers.get('x-acs-action')
    const parameters = Object.fromEntries([
      ...new URL(request.url).searchParams,
      ...new URLSearchParams(await request.text()),
    ])
    calls.push({ action, parameters })
    if (action === 'SendSms') return Response.json(failSms
      ? { Code: 'isv.BUSINESS_LIMIT_CONTROL', Message: 'private provider detail 001234', RequestId: 'local-request' }
      : { Code: 'OK', RequestId: 'local-request' })
    if (action === 'VerifyIntelligentCaptcha') return Response.json({
      Code: 'Success', Result: { VerifyResult: parameters.CaptchaVerifyParam === 'valid-proof' },
    })
    return new Response('Unexpected SDK action', { status: 400 })
  },
})

function useLocalTransport(adapter: object) {
  const { client } = adapter as { client: { _endpoint: string; _protocol: string } }
  client._endpoint = `127.0.0.1:${server.port}`
  client._protocol = 'http'
}

try {
  const credentials = { accessKeyId: 'test-key-id', accessKeySecret: 'test-secret' }
  const sender = new AliyunSmsSender({ ...credentials, signName: 'Test sign', templateCode: 'SMS_TEST' })
  const verifier = new AliyunSmsCaptchaVerifier({ ...credentials, sceneId: 'test-scene', region: 'cn' })
  useLocalTransport(sender)
  useLocalTransport(verifier)
  await sender.send('+8613800138000', '001234')
  assert.equal(await verifier.verify('valid-proof'), true)
  assert.equal(await verifier.verify('invalid-proof'), false)
  failSms = true
  await assert.rejects(sender.send('+8613800138000', '001234'), {
    message: 'SMS provider could not accept the request.',
  })
  assert.deepEqual(calls.map(call => call.action), ['SendSms', 'VerifyIntelligentCaptcha', 'VerifyIntelligentCaptcha', 'SendSms'])
  for (const [key, value] of Object.entries({ PhoneNumbers: '13800138000', SignName: 'Test sign', TemplateCode: 'SMS_TEST', TemplateParam: '{"code":"001234"}' })) {
    assert.equal(calls[0]!.parameters[key], value)
  }
  assert.equal(calls[1]!.parameters.SceneId, 'test-scene')
  console.log('Aliyun SDK bundled transport verified.')
} finally {
  await server.stop(true)
}
