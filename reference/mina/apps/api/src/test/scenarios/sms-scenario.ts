import { SmsService, type SmsCaptchaVerifier, type SmsConfig } from '../../modules/accounts/sms/sms.service'
import { FakeSmsRepository } from '../doubles/accounts/fake-sms.repository'
import type { SmsDiagnosticLogger } from '../../modules/accounts/sms/sms-diagnostics'

export const createSmsScenario = (options: { config?: Partial<SmsConfig>; captcha?: SmsCaptchaVerifier; logger?: SmsDiagnosticLogger } = {}) => {
  let time = Date.now()
  const now = () => new Date(time)
  const repository = new FakeSmsRepository()
  const sent: { phone: string; code: string }[] = []
  const sender = { async send(phone: string, code: string) { sent.push({ phone, code }) } }
  const config: SmsConfig = {
    secret: 'sms-test-secret-only-never-production-0123456789', ttlSeconds: 300, cooldownSeconds: 60,
    maxAttempts: 5, phoneHourlyLimit: 5, phoneDailyLimit: 10, ipHourlyLimit: 20, ipDailyLimit: 100,
    globalDailyLimit: 1000, ...options.config,
  }
  const service = new SmsService(repository, sender, config, options.captcha, now, options.logger)
  return { service, repository, sender, sent, config, now, advance: (seconds: number) => { time += seconds * 1000 } }
}
