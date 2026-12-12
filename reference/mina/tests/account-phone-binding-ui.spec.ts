import { test, expect, type Page } from '@playwright/test'
import { createRequire } from 'node:module'

const requireApi = createRequire(`${process.cwd()}/apps/api/package.json`)
const { createChallenge, verifySolution } = requireApi('altcha-lib')
const { deriveKey } = requireApi('altcha-lib/algorithms/pbkdf2')
const timestamp = '2026-09-10T00:00:00.000Z'
const phone = '+8613800138000'
const password = 'binding-test-password'
const codeResponse = { challengeId: 'c867e990-e9a2-4d26-950a-b357291d4492', expiresInSeconds: 300, retryAfterSeconds: 60 }
const authConfig = { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: false, smsLoginEnabled: true, smsRegistrationEnabled: true }

test('phone account sets its first password with SMS, then changes it with the old password', async ({ page }) => {
  await setup(page, { bound: true })
  let hasPassword = false
  let setupCalls = 0
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword } }))
  await page.route('**/api/auth/password/code', route => {
    expect(route.request().postDataJSON()).toEqual({})
    return route.fulfill({ json: codeResponse })
  })
  await page.route('**/api/auth/password/setup', route => {
    setupCalls++
    expect(route.request().postDataJSON()).toEqual({ challengeId: codeResponse.challengeId, code: '123456', newPassword: password })
    if (setupCalls === 1) return route.fulfill({ status: 401, json: { error: { code: 'SMS_CODE_INVALID', message: '验证码无效或已过期' } } })
    hasPassword = true
    return route.fulfill({ json: { success: true } })
  })
  let changed = false
  await page.route('**/api/account/password', route => {
    expect(route.request().postDataJSON()).toEqual({ currentPassword: password, newPassword: 'changed-password' })
    changed = true
    return route.fulfill({ json: { success: true } })
  })
  await page.goto('/account/password')
  await expect(page.getByRole('heading', { name: '设置密码', exact: true })).toBeVisible()
  await expect(page.locator('input[name=currentPassword]')).toHaveCount(0)
  const submit = page.getByRole('button', { name: '设置密码', exact: true })
  await expect(submit).toBeDisabled()
  await page.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(page.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
  await page.getByLabel('6 位短信验证码', { exact: true }).fill('123456')
  await page.locator('input[name=newPassword]').fill(password)
  await page.locator('input[name=confirmPassword]').fill('different-password')
  await submit.click()
  expect(setupCalls).toBe(0)
  await page.locator('input[name=confirmPassword]').fill(password)
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('验证码无效')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(submit).toHaveCSS('height', '32px')
  await expect(submit).toHaveCSS('border-radius', '6px')
  await page.screenshot({ path: 'test-results/password-setup-mobile.png', fullPage: true })
  await submit.click()
  await expect(page.getByRole('heading', { name: '修改密码', exact: true })).toBeVisible()
  await expect(page.getByLabel('6 位短信验证码', { exact: true })).toHaveCount(0)
  await expect(page.locator('input[name=newPassword]')).toHaveValue('')
  await page.locator('input[name=currentPassword]').fill(password)
  await page.locator('input[name=newPassword]').fill('changed-password')
  await page.locator('input[name=confirmPassword]').fill('changed-password')
  await page.getByRole('button', { name: '修改密码', exact: true }).click()
  await expect.poll(() => changed).toBe(true)
  await expect(page.locator('input[name=currentPassword]')).toHaveValue('')
  await page.reload()
  await expect(page.getByRole('heading', { name: '修改密码', exact: true })).toBeVisible()
})

async function setup(page: Page, options: { bound?: boolean; smsEnabled?: boolean; locale?: string; captcha?: boolean } = {}) {
  let auth = {
    session: { id: 'existing-session', userId: 'existing-user', token: 'p'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' },
    user: { id: 'existing-user', role: 'user', username: 'storymaker', displayName: '林间', email: 'creator@example.test', createdAt: timestamp, updatedAt: timestamp, ...(options.bound ? { phone } : {}) },
  }
  await page.addInitScript(({ auth, locale }) => {
    localStorage.setItem('mina.locale', locale)
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, locale: options.locale ?? 'zh-Hans' })
  await page.route(url => url.pathname.startsWith('/api/'), r => r.fulfill({ json: {} }))
  await page.route('**/api/auth/session', r => r.fulfill({ json: auth }))
  await page.route('**/api/account/me', r => r.fulfill({ json: { user: auth.user } }))
  await page.route('**/api/auth/methods', r => r.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', r => r.fulfill({ json: { ...authConfig, smsLoginEnabled: options.smsEnabled ?? true,
    ...(options.captcha ? { smsCaptcha: { provider: 'altcha', challengeUrl: '/api/auth/captcha/challenge' } } : {}),
  } }))
  return { bind: () => { auth = { ...auth, user: { ...auth.user, phone, updatedAt: '2026-09-10T01:00:00.000Z' } }; return { user: auth.user } } }
}

async function openBinding(page: Page, path = '/account/password') {
  await page.goto(path)
  await page.getByRole('button', { name: '绑定手机号', exact: true }).click()
  return page.getByRole('dialog', { name: '绑定手机号', exact: true })
}

async function fillCredentials(page: Page) {
  const dialog = page.getByRole('dialog', { name: '绑定手机号', exact: true })
  await dialog.getByLabel('当前账号密码', { exact: true }).fill(password)
  await dialog.getByLabel('手机号（中国大陆）', { exact: true }).fill('13800138000')
  return dialog
}

test('password account binds through ALTCHA and keeps the same identity across security settings and reload', async ({ page }) => {
  const state = await setup(page, { captcha: true })
  const hmacSignatureSecret = 'binding-browser-test-secret-1234567890', hmacKeySignatureSecret = 'binding-browser-test-key-1234567890'
  await page.route('**/api/auth/captcha/challenge', async r => r.fulfill({ json: await createChallenge({ algorithm: 'PBKDF2/SHA-256', cost: 1000, counter: 40, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret, expiresAt: new Date(Date.now() + 300000) }) }))
  let verified = false
  await page.route('**/api/auth/phone/code', async r => {
    const input = r.request().postDataJSON()
    expect(input).toMatchObject({ phone, currentPassword: password })
    const proof = JSON.parse(Buffer.from(input.captchaVerifyParam, 'base64').toString())
    verified = (await verifySolution({ ...proof, deriveKey, hmacSignatureSecret, hmacKeySignatureSecret })).verified
    return r.fulfill({ json: codeResponse })
  })
  await page.route('**/api/auth/phone/bind', r => {
    expect(r.request().postDataJSON()).toEqual({ phone, currentPassword: password, code: '123456', challengeId: codeResponse.challengeId })
    return r.fulfill({ json: state.bind() })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/account/password')
  await expect(page.getByRole('region', { name: '手机号登录' })).toContainText('未绑定')
  await page.screenshot({ path: 'temp/phone-binding/profile-desktop.png', fullPage: true })
  await page.getByRole('button', { name: '绑定手机号', exact: true }).click()
  const dialog = await fillCredentials(page)
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeDisabled()
  await page.screenshot({ path: 'temp/phone-binding/dialog-desktop.png', fullPage: true })
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect.poll(() => verified).toBe(true)
  await expect(page.getByRole('dialog', { name: '安全验证', exact: true })).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('6 位短信验证码', { exact: true }).fill('123456')
  await dialog.getByRole('button', { name: '验证并绑定' }).click()
  await expect(dialog).toHaveCount(0)
  const card = page.getByRole('region', { name: '手机号登录' })
  await expect(card).toContainText('已绑定')
  await expect(card).toContainText('+86 138 •••• 8000')
  await expect(card.getByRole('status')).toContainText('绑定成功')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mina.auth.session')!).user)).toMatchObject({ id: 'existing-user', phone, email: 'creator@example.test' })
  await page.screenshot({ path: 'temp/phone-binding/profile-bound.png', fullPage: true })
  await page.goto('/account/password')
  await expect(card).toContainText('+86 138 •••• 8000')
  await expect(page.getByRole('button', { name: '绑定手机号', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(card).toContainText('已绑定')
})

test('mobile settings handles password errors, clears changed-phone proof, and preserves cooldown on reopen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  let sends = 0
  await page.route('**/api/auth/phone/code', r => {
    sends++
    return sends === 1 ? r.fulfill({ status: 401, json: { error: { code: 'ACCOUNT_CURRENT_PASSWORD_INVALID', message: '当前密码不正确。' } } }) : r.fulfill({ json: codeResponse })
  })
  await openBinding(page)
  const dialog = await fillCredentials(page)
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('当前密码不正确')
  await dialog.getByLabel('当前账号密码', { exact: true }).fill('another-correct-password')
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('验证码已发送')
  await dialog.getByLabel('6 位短信验证码', { exact: true }).fill('12345')
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeDisabled()
  await dialog.getByLabel('6 位短信验证码', { exact: true }).fill('123456')
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeEnabled()
  await page.screenshot({ path: 'temp/phone-binding/dialog-mobile.png', fullPage: true })
  await dialog.getByLabel('手机号（中国大陆）', { exact: true }).fill('13900000000')
  await expect(dialog.getByLabel('6 位短信验证码', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('button', { name: '绑定手机号', exact: true }).click()
  await expect(dialog.getByLabel('当前账号密码', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
  expect(sends).toBe(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.screenshot({ path: 'temp/phone-binding/settings-mobile.png', fullPage: true })
})

test('expired verification cannot be submitted and rate-limit responses start the cooldown', async ({ page }) => {
  await setup(page)
  await page.clock.install()
  let sends = 0
  await page.route('**/api/auth/phone/code', r => {
    sends++
    return sends === 1 ? r.fulfill({ json: { ...codeResponse, expiresInSeconds: 1, retryAfterSeconds: 1 } })
      : r.fulfill({ status: 429, json: { error: { code: 'AUTH_RATE_LIMITED', message: '操作过于频繁，请稍后重试。', params: { retryAfterSeconds: 90 } } } })
  })
  await openBinding(page)
  const dialog = await fillCredentials(page)
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('验证码已发送')
  await dialog.getByLabel('6 位短信验证码', { exact: true }).fill('123456')
  await page.clock.fastForward(2000)
  await expect(dialog.getByRole('status')).toContainText('验证码已过期')
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeDisabled()
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('操作过于频繁')
  await expect(dialog.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
})

test('SMS disabled keeps a discoverable unavailable card', async ({ page }) => {
  await setup(page, { smsEnabled: false })
  await page.goto('/account/password')
  await expect(page.getByRole('region', { name: '手机号登录' })).toContainText('短信登录暂未开放')
  await expect(page.getByRole('button', { name: '绑定手机号', exact: true })).toBeDisabled()
})

test('English phone settings and dialog fit a narrow screen', async ({ page }) => {
  await setup(page, { locale: 'en' })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/account/password')
  await page.getByRole('button', { name: 'Connect phone', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect phone', exact: true })
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'temp/phone-binding/dialog-mobile-en.png', fullPage: true })
})

test('a phone used by another account leaves this account unchanged and requires a new verification', async ({ page }) => {
  await setup(page)
  await page.route('**/api/auth/phone/code', r => r.fulfill({ json: codeResponse }))
  await page.route('**/api/auth/phone/bind', r => r.fulfill({ status: 409, json: { error: { code: 'PHONE_ALREADY_REGISTERED', message: '该手机号已注册，请使用短信登录。' } } }))
  await openBinding(page)
  const dialog = await fillCredentials(page)
  await dialog.getByRole('button', { name: '获取验证码', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('验证码已发送')
  await dialog.getByLabel('6 位短信验证码', { exact: true }).fill('123456')
  await dialog.getByRole('button', { name: '验证并绑定' }).click()
  await expect(dialog.getByRole('alert')).toContainText('该手机号已被其他账号使用，请更换手机号')
  await expect(dialog.getByLabel('6 位短信验证码', { exact: true })).toHaveValue('')
  await expect(dialog.getByRole('button', { name: '验证并绑定' })).toBeDisabled()
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem('mina.auth.session')!).user)
  expect(user.id).toBe('existing-user')
  expect(user.phone).toBeUndefined()
})

test('configuration errors are visible and can be retried without leaving settings', async ({ page }) => {
  await setup(page)
  let failed = true
  await page.route('**/api/auth/config', r => failed
    ? r.fulfill({ status: 503, json: {} })
    : r.fulfill({ json: authConfig }))
  await page.goto('/account/password')
  const card = page.getByRole('region', { name: '手机号登录' })
  await expect(card).toContainText('暂时无法读取登录方式')
  await expect(card.getByRole('button', { name: '绑定手机号', exact: true })).toBeDisabled()
  failed = false
  await card.getByRole('button', { name: '重试', exact: true }).click()
  await expect(card.getByRole('button', { name: '绑定手机号', exact: true })).toBeEnabled()
})
