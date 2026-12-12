import type DysmsapiClient from '@alicloud/dysmsapi20170525'
import type CaptchaClient from '@alicloud/captcha20230305'
import { $OpenApiUtil } from '@alicloud/openapi-core'
import { RuntimeOptions } from '@darabonba/typescript'
import type { SmsSender, SmsCaptchaVerifier } from './sms.service'
import { SmsProviderError, smsErrorDetails } from './sms-diagnostics'

// These SDKs publish CommonJS exports.default. Bun's ESM bundler can wrap the
// entire exports object as the default import; read the CJS export explicitly.
// Literal require paths keep both SDKs embedded in standalone executables.
const { default: Dysmsapi, SendSmsRequest } = require('@alicloud/dysmsapi20170525') as typeof import('@alicloud/dysmsapi20170525')
const { default: Captcha, VerifyIntelligentCaptchaRequest } = require('@alicloud/captcha20230305') as typeof import('@alicloud/captcha20230305')

interface AliyunCredentials {
  accessKeyId: string
  accessKeySecret: string
}

const runtime = () => new RuntimeOptions({ connectTimeout: 5000, readTimeout: 10000, autoretry: false, maxAttempts: 1 })

/** Provider errors must not escape: SDK exceptions can contain signed requests and OTPs. */
export class AliyunSmsSender implements SmsSender {
  private readonly client: DysmsapiClient
  constructor(private readonly config: AliyunCredentials & { signName: string; templateCode: string }) {
    this.client = new Dysmsapi(new $OpenApiUtil.Config({ ...config, endpoint: 'dysmsapi.aliyuncs.com', protocol: 'HTTPS' }))
  }

  async send(phone: string, code: string): Promise<void> {
    try {
      const response = await this.client.sendSmsWithOptions(new SendSmsRequest({
        phoneNumbers: phone.slice(3),
        signName: this.config.signName,
        templateCode: this.config.templateCode,
        templateParam: JSON.stringify({ code }),
      }), runtime())
      if (response.body?.code !== 'OK') {
        throw new SmsProviderError({
          ...smsErrorDetails({ code: response.body?.code, requestId: response.body?.requestId, statusCode: response.statusCode }),
          providerStage: 'response',
        })
      }
    } catch (error) {
      if (error instanceof SmsProviderError) throw error
      throw new SmsProviderError({ ...smsErrorDetails(error), providerStage: 'request' })
    }
  }
}

export class AliyunSmsCaptchaVerifier implements SmsCaptchaVerifier {
  private readonly client: CaptchaClient
  constructor(private readonly config: AliyunCredentials & { sceneId: string; region: 'cn' | 'sgp' }) {
    this.client = new Captcha(new $OpenApiUtil.Config({
      ...config,
      endpoint: config.region === 'cn' ? 'captcha.cn-shanghai.aliyuncs.com' : 'captcha.ap-southeast-1.aliyuncs.com',
      protocol: 'HTTPS',
    }))
  }

  async verify(captchaVerifyParam: string): Promise<boolean> {
    try {
      const response = await this.client.verifyIntelligentCaptchaWithOptions(new VerifyIntelligentCaptchaRequest({
        captchaVerifyParam,
        sceneId: this.config.sceneId,
      }), runtime())
      return response.body?.code === 'Success' && response.body.result?.verifyResult === true
    } catch {
      // Sending SMS has a monetary cost: an unavailable CAPTCHA must not bypass the configured gate.
      return false
    }
  }
}
