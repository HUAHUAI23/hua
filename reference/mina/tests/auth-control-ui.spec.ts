import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'

const requireApi = createRequire(`${process.cwd()}/apps/api/package.json`)
const { createChallenge, verifySolution } = requireApi('altcha-lib')
const { deriveKey } = requireApi('altcha-lib/algorithms/pbkdf2')
const now = new Date().toISOString()
const policy = {
  registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: false, smsLoginEnabled: true, smsRegistrationEnabled: true, captchaProvider: 'altcha',
  sms: { ttlSeconds: 300, cooldownSeconds: 60, maxAttempts: 5, phoneHourlyLimit: 5, phoneDailyLimit: 10, ipHourlyLimit: 20, ipDailyLimit: 100, globalDailyLimit: 1000 },
  registrationIp: { limit: 3, windowMinutes: 60, blockMinutes: 1440 }, passwordLockout: { enabled: true, threshold: 3, windowMinutes: 15, durationMinutes: 15 },
}
const overview = { policy, revision: 1, updatedAt: now, source: 'database', capabilities: { sms: true, altcha: true, aliyun: false },
  globalUsage: { id: 'global_day', count: 236, limit: 1000, expiresAt: '2099-01-01T00:00:00.000Z', limited: false }, recentChanges: [] }
const auth = { session: { id: 'session', userId: 'admin', token: 'a'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'admin', role: 'admin', username: 'admin', displayName: '平台运营', createdAt: now, updatedAt: now } }

test.beforeEach(async ({ page }) => { await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans')) })

test('ALTCHA solves a real browser challenge and submits a server-verifiable proof on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/auth/config', r => r.fulfill({ json: { ...policy, smsCaptcha: { provider: 'altcha', challengeUrl: '/api/auth/captcha/challenge' } } }))
  const hmacSignatureSecret = 'browser-test-secret-1234567890', hmacKeySignatureSecret = 'browser-test-key-secret-1234567890'
  await page.route('**/api/auth/captcha/challenge', async r => r.fulfill({ json: await createChallenge({ algorithm: 'PBKDF2/SHA-256', cost: 1000, counter: 40, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret, expiresAt: new Date(Date.now() + 300000) }) }))
  let verified = false
  await page.route('**/api/auth/sms/code', async r => {
    const input = r.request().postDataJSON()
    const payload = JSON.parse(Buffer.from(input.captchaVerifyParam, 'base64').toString())
    verified = (await verifySolution({ ...payload, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret })).verified
    return r.fulfill({ json: { challengeId: 'c867e990-e9a2-4d26-950a-b357291d4492', expiresInSeconds: 300, retryAfterSeconds: 60 } })
  })
  await page.goto('/login')
  await page.locator('#mina-auth-phone').fill('13800138000')
  await page.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect.poll(() => verified, { timeout: 20000 }).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('验证码已发送')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const purpose of ['login', 'register'] as const) {
  for (const recovery of ['checkbox', 'reopen'] as const) {
    test(`ALTCHA recovers from a failed challenge via ${recovery} during SMS ${purpose}`, async ({ page }) => {
      await page.route('**/api/auth/config', r => r.fulfill({ json: { ...policy, smsCaptcha: { provider: 'altcha', challengeUrl: '/api/auth/captcha/challenge' } } }))
      const hmacSignatureSecret = 'retry-test-secret-1234567890', hmacKeySignatureSecret = 'retry-test-key-secret-1234567890'
      let challengeRequests = 0
      await page.route('**/api/auth/captcha/challenge', async r => {
        if (++challengeRequests === 1) return r.fulfill({ status: 503, json: {} })
        return r.fulfill({ json: await createChallenge({ algorithm: 'PBKDF2/SHA-256', cost: 1000, counter: 40, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret, expiresAt: new Date(Date.now() + 300000) }) })
      })
      const sent: { phone: string; purpose: string; verified: boolean }[] = []
      await page.route('**/api/auth/sms/code', async r => {
        const input = r.request().postDataJSON()
        const payload = JSON.parse(Buffer.from(input.captchaVerifyParam, 'base64').toString())
        const { verified } = await verifySolution({ ...payload, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret })
        sent.push({ phone: input.phone, purpose: input.purpose, verified })
        return r.fulfill({ json: { challengeId: 'c867e990-e9a2-4d26-950a-b357291d4492', expiresInSeconds: 300, retryAfterSeconds: 60 } })
      })
      await page.goto('/login')
      if (purpose === 'register') await page.getByRole('button', { name: '注册', exact: true }).click()
      await page.getByLabel('手机号（中国大陆）', { exact: true }).fill('13800138000')
      const send = page.getByRole('button', { name: '获取验证码', exact: true })
      await send.click()
      const dialog = page.getByRole('dialog', { name: '安全验证', exact: true })
      await expect(dialog).toContainText('验证失败')
      expect(sent).toEqual([])
      if (recovery === 'checkbox') {
        await dialog.getByRole('checkbox', { name: '我不是机器人', exact: true }).click()
      } else {
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await expect(dialog).toHaveCount(0)
        await send.click()
      }
      await expect.poll(() => sent).toEqual([{ phone: '+8613800138000', purpose, verified: true }])
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('status')).toContainText('验证码已发送')
      await expect(page.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
      expect(challengeRequests).toBe(2)
    })
  }
}

test('admin edits live quota and explicitly resets an IP with an audit reason', async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem('mina.auth.session', JSON.stringify(value)), auth)
  await page.route(url => url.pathname.startsWith('/api/'), r => r.fulfill({ json: {} }))
  await page.route('**/api/auth/session', r => r.fulfill({ json: auth }))
  let saved: typeof overview.policy | undefined
  await page.route('**/api/admin/auth/settings', r => {
    if (r.request().method() === 'PUT') {
      const input = r.request().postDataJSON()
      expect(input.revision).toBe(1); expect(input.reason).toBe('活动期间提高短信额度')
      saved = input.policy
      return r.fulfill({ json: { ...overview, policy: saved, revision: 2, globalUsage: { ...overview.globalUsage, limit: 2000 } } })
    }
    return r.fulfill({ json: saved ? { ...overview, policy: saved, revision: 2 } : overview })
  })
  const ipInfo = { ip: '203.0.113.8', blockedUntil: '2099-01-01T00:00:00.000Z', registrationAttempts: 4, registrationLimit: 3, limits: [{ id: 'ip_day', count: 100, limit: 100, expiresAt: '2099-01-01T00:00:00.000Z', limited: true }] }
  await page.route('**/api/admin/auth/ip?*', r => r.fulfill({ json: ipInfo }))
  let reset: unknown
  await page.route('**/api/admin/auth/ip/reset', r => { reset = r.request().postDataJSON(); return r.fulfill({ json: { ...ipInfo, blockedUntil: null, registrationAttempts: 0, limits: [{ ...ipInfo.limits[0], count: 0, limited: false, expiresAt: null }] } }) })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin/auth')
  await expect(page.getByRole('heading', { name: '短信与认证', exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/auth-control/admin-settings.png', fullPage: true })
  await page.getByRole('tab', { name: '短信限额' }).click()
  await page.getByLabel('全站 / 24 小时', { exact: true }).fill('2000')
  await page.getByLabel('修改备注（必填）', { exact: true }).fill('活动期间提高短信额度')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect.poll(() => saved?.sms.globalDailyLimit).toBe(2000)
  await page.getByRole('textbox', { name: 'IP', exact: true }).fill('203.0.113.8')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await page.getByRole('button', { name: '解除该 IP 的限制', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('使用此 IP 的所有人')
  await expect(dialog.getByRole('button', { name: '确认解除' })).toBeDisabled()
  await dialog.getByLabel('修改备注（必填）').fill('共享网络误拦截已核实')
  await dialog.getByRole('button', { name: '确认解除' }).click()
  await expect.poll(() => reset).toEqual({ ip: '203.0.113.8', reason: '共享网络误拦截已核实' })
  await expect(dialog).toHaveCount(0)
})
