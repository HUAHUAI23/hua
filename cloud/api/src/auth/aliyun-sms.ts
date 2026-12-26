import { createHash, createHmac, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ApiConfig } from '../config.ts'
import { AuthError } from './errors.ts'
import type { SmsProvider } from './sms.ts'

type Settings = NonNullable<ApiConfig['sms']>
type Transport = (url: string, init: RequestInit) => Promise<Response>
const host = 'dysmsapi.aliyuncs.com'
const accepted = z.object({ Code: z.literal('OK') })

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

/** ACS3 signs the exact form bytes. Keep the phone and template variables out of the URL. */
function signedHeaders(settings: Settings, body: string) {
  const hash = sha256(body)
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    host,
    'x-acs-action': 'SendSms',
    'x-acs-content-sha256': hash,
    'x-acs-date': new Date().toISOString().slice(0, 19) + 'Z',
    'x-acs-signature-nonce': randomUUID(),
    'x-acs-version': '2017-05-25',
  }
  const names = Object.keys(headers).join(';')
  const canonical = Object.entries(headers).map(([key, value]) => key + ':' + value + '\n').join('')
  const request = ['POST', '/', '', canonical, names, hash].join('\n')
  const algorithm = 'ACS3-HMAC-SHA256'
  const signature = createHmac('sha256', settings.accessKeySecret).update(algorithm + '\n' + sha256(request)).digest('hex')
  return {
    ...headers,
    authorization: `${algorithm} Credential=${settings.accessKeyId},SignedHeaders=${names},Signature=${signature}`,
  }
}

/** Mainland China SendSms. Submit once, including when the carrier's outcome is unknown. */
export function aliyunSms(
  settings: Settings,
  verifyCaptcha: SmsProvider['verifyCaptcha'],
  transport: Transport = fetch,
): SmsProvider {
  return {
    verifyCaptcha,
    normalizePhone(phone) {
      const match = /^(?:\+86)?(1[3-9]\d{9})$/.exec(phone)
      if (!match) throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Use a mainland China mobile number')
      return '+86' + match[1]
    },
    async send(phone, code) {
      const body = new URLSearchParams({
        RegionId: settings.region,
        PhoneNumbers: phone.slice(3),
        SignName: settings.signName,
        TemplateCode: settings.templateCode,
        TemplateParam: JSON.stringify({ code }),
      }).toString()
      try {
        const response = await transport('https://' + host + '/', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: signedHeaders(settings, body), body,
        })
        if (response.ok && accepted.safeParse(await response.json()).success) return
      } catch {
        // Transport and parsing errors may contain the signed request or the OTP.
      }
      throw new Error('SMS delivery unavailable')
    },
  }
}
