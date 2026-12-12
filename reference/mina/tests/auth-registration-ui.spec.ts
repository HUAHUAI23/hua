import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
})

const smsConfig = {
  registrationEnabled: true, passwordLoginEnabled: false, passwordRegistrationEnabled: false,
  smsLoginEnabled: true, smsRegistrationEnabled: true,
}
const challengeId = 'c867e990-e9a2-4d26-950a-b357291d4492'

test('SMS login submits through the automatic-registration endpoint and continues after account creation', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: smsConfig }))
  await page.route('**/api/auth/sms/code', route => route.fulfill({ json: { challengeId, expiresInSeconds: 300, retryAfterSeconds: 60 } }))
  let submitted: unknown
  await page.route('**/api/auth/sms/login', route => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ json: {
      session: { expiresAt: '2099-01-01T00:00:00.000Z', id: 'session-new-phone', token: 's'.repeat(40), userId: 'user-new-phone' },
      user: { id: 'user-new-phone', username: 'u_newphone', phone: '+8613800138000', displayName: '13800138000', role: 'user', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } })
  })
  await page.goto('/login')
  await page.locator('#mina-auth-phone').fill('13800138000')
  await page.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('验证码已发送')
  await page.locator('#mina-auth-sms-code').fill('123456')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect.poll(() => submitted).toEqual({ phone: '+8613800138000', code: '123456', challengeId })
  await expect(page).not.toHaveURL(/\/login/)
})

test('SMS-only registration and login hide password inputs and submit the correct purpose', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: smsConfig }))
  const sent: unknown[] = []
  await page.route('**/api/auth/sms/code', route => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ json: { challengeId, expiresInSeconds: 300, retryAfterSeconds: 60 } })
  })
  let submitted: unknown
  await page.route('**/api/auth/sms/register', route => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ status: 401, json: { error: { code: 'SMS_CODE_INVALID', message: '验证码错误或已失效。' } } })
  })
  await page.goto('/login')
  await expect(page.locator('#mina-auth-phone')).toBeVisible()
  await expect(page.locator('#mina-auth-identifier')).toHaveCount(0)
  await page.getByRole('button', { name: '注册', exact: true }).click()
  await expect(page.locator('#mina-auth-email')).toHaveCount(0)
  await expect(page.locator('input[type="password"]')).toHaveCount(0)
  await page.locator('#mina-auth-phone').fill('13800138000')
  await page.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('验证码已发送')
  await expect(page.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
  await page.locator('#mina-auth-sms-code').fill('123456')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect.poll(() => submitted).toEqual({ phone: '+8613800138000', code: '123456', challengeId })
  expect(sent).toEqual([{ phone: '+8613800138000', purpose: 'register' }])
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('#mina-auth-sms-code')).toHaveValue('')
  await expect(page.locator('button[type="submit"]')).toBeDisabled()
})

test('password login can remain enabled while registration requires SMS', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: { ...smsConfig, passwordLoginEnabled: true } }))
  await page.goto('/login')
  await expect(page.locator('#mina-auth-phone')).toBeVisible()
  await page.getByRole('button', { name: '密码登录', exact: true }).click()
  await expect(page.locator('#mina-auth-identifier')).toBeVisible()
  await page.getByRole('button', { name: '短信登录', exact: true }).click()
  await expect(page.locator('#mina-auth-phone')).toBeVisible()
  await page.getByRole('button', { name: '注册', exact: true }).click()
  await expect(page.locator('#mina-auth-phone')).toBeVisible()
  await expect(page.getByRole('button', { name: '密码登录', exact: true })).toHaveCount(0)
  await expect(page.locator('#mina-auth-new-password')).toHaveCount(0)
})

test('server throttling starts a visible countdown', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: smsConfig }))
  await page.route('**/api/auth/sms/code', route => route.fulfill({ status: 429, json: {
    error: { code: 'AUTH_RATE_LIMITED', message: '操作过于频繁，请稍后重试。', params: { retryAfterSeconds: 120 } },
  } }))
  await page.goto('/login')
  await page.locator('#mina-auth-phone').fill('13800138000')
  await page.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('操作过于频繁')
  await expect(page.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
  await expect(page.locator('button[type="submit"]')).toBeDisabled()
})

test('enabled CAPTCHA passes its proof to the server instead of sending based on a local success flag', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: {
    ...smsConfig, smsCaptcha: { provider: 'aliyun', sceneId: 'test-scene', region: 'cn', prefix: 'test-prefix' },
  } }))
  await page.route('https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js', route => route.fulfill({
    contentType: 'application/javascript', body: `window.initAliyunCaptcha = function(options) {
      document.querySelector(options.button).onclick = function() { options.success('server-verifiable-proof'); };
      options.getInstance({ hide: function() {} });
    };`,
  }))
  let submitted: unknown
  await page.route('**/api/auth/sms/code', route => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ status: 400, json: { error: { code: 'SMS_CAPTCHA_INVALID', message: '安全验证未通过，请重新验证。' } } })
  })
  await page.goto('/login')
  await page.locator('#mina-auth-phone').fill('13800138000')
  const send = page.getByRole('button', { name: '获取验证码', exact: true })
  await expect(send).toBeEnabled({ timeout: 10_000 })
  await send.click()
  await expect.poll(() => submitted).toEqual({ phone: '+8613800138000', purpose: 'login', captchaVerifyParam: 'server-verifiable-proof' })
  await expect(page.getByRole('alert')).toContainText('安全验证未通过')
  await expect(page.locator('button[type="submit"]')).toBeDisabled()
})

test('configuration failures never fall back to an unconfirmed password form', async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ status: 503, json: {} }))
  await page.goto('/login')
  await expect(page.getByRole('alert')).toContainText('登录方式加载失败', { timeout: 20_000 })
  await expect(page.locator('#mina-auth-password')).toHaveCount(0)
  await expect(page.locator('#mina-auth-new-password')).toHaveCount(0)
})

for (const registrationEnabled of [true, false]) test(`registration entry follows server configuration: ${registrationEnabled}`, async ({ page }) => {
  await page.route('**/api/auth/config', route => route.fulfill({ json: {
    registrationEnabled, passwordLoginEnabled: true, passwordRegistrationEnabled: true,
    smsLoginEnabled: false, smsRegistrationEnabled: false,
  } }))
  await page.goto('/login')
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  await expect(page.locator('#mina-auth-identifier')).toBeVisible()
  const register = page.getByRole('button', { name: '注册', exact: true })
  if (registrationEnabled) {
    await expect(register).toBeVisible()
    await register.click()
    await expect(page.locator('#mina-auth-email')).toBeVisible()
    await expect(page.getByText('当前未开放注册。', { exact: true })).toHaveCount(0)
  } else {
    await expect(page.getByText('当前未开放注册。', { exact: true })).toBeVisible()
    await expect(register).toHaveCount(0)
    await expect(page.locator('#mina-auth-email')).toHaveCount(0)
    let logins = 0
    await page.route('**/api/auth/login', route => {
      logins++
      return route.fulfill({ status: 401, json: { error: { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误。' } } })
    })
    await page.locator('#mina-auth-identifier').fill('existing-user')
    await page.locator('#mina-auth-password').fill('existing-password')
    await page.locator('button[type="submit"]').click()
    await expect.poll(() => logins).toBe(1)
  }
})
