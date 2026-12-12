import { modelPreferences } from './model-preferences.fixture'
import { languageModelCatalog } from './language-model-catalog.fixture'
import { test, expect, type Page } from '@playwright/test'
import { utimes } from 'node:fs/promises'
import { resolve } from 'node:path'
const now = '2026-09-11T01:00:00.000Z'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const config = { mainModel: '', chatModel: '', fastModel: '', judgeModel: '', providerName: 'google', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }
/** What every saved connection carries now: its share in the pool and the router's live view. */
const pool = { weight: 100, health: { state: 'healthy', failures: 0 } }
const overviewOf = (items: unknown[]) => ({ encryptionAvailable: true, traffic: { scope: 'replica', windowMinutes: 60 }, items })
async function setup(page: Page, role = 'admin', authenticated = true) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { ...user, role } }
  await page.addInitScript(({ auth, authenticated }) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    if (authenticated) localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, authenticated })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences() }))
  await page.route(url => url.pathname === '/api/language-models', route => route.fulfill({ json: { items: languageModelCatalog() } }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: auth.user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: true, smsRegistrationEnabled: true } }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

for (const role of ['user', 'admin']) test(`unavailable platform AI shows user guidance and the enable link only for ${role}`, async ({ page }) => {
  await setup(page, role)
  const disabled = { ...platform, systemCredentialsEnabled: false }
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: disabled } }))
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: {
    platform: disabled, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })),
  } }))
  await page.goto('/account/ai-credentials')
  await expect(page.getByText(role === 'admin'
    ? '平台 AI 尚未启用。你可以前往平台 AI 设置启用服务，或添加自己的 API 密钥并选择「我的连接」。'
    : '平台 AI 暂未提供服务，请添加自己的 API 密钥，并选择「我的连接」继续使用。')).toBeVisible()
  await expect(page.getByText(/已被管理员停用/)).toHaveCount(0)
  const enable = page.getByRole('link', { name: '前往启用', exact: true })
  if (role === 'admin') await expect(enable).toHaveAttribute('href', '/admin/ai-policy')
  else await expect(enable).toHaveCount(0)
})

test('account navigation shares the admin rhythm and binding has exactly one home', async ({ page }) => {
  await setup(page)
  await page.goto('/account/settings')
  await expect(page.getByRole('heading', { name: '外观与语言', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '绑定手机号', exact: true })).toHaveCount(0)
  const nav = page.getByRole('navigation', { name: '账户设置' })
  await expect(nav.getByRole('link', { name: '平台 AI' })).toHaveCount(0)
  const personal = await nav.getByRole('link', { name: '登录与安全' }).evaluate(el => ({ height: getComputedStyle(el).height, radius: getComputedStyle(el).borderRadius, fontSize: getComputedStyle(el).fontSize }))
  await nav.getByRole('link', { name: '登录与安全' }).click()
  await expect(page.getByRole('region', { name: '手机号登录' })).toHaveCount(1)
  await page.screenshot({ path: 'temp/settings-redesign/security-desktop.png', fullPage: true })
  await page.goto('/account/profile')
  await expect(page.getByRole('button', { name: '绑定手机号', exact: true })).toHaveCount(0)
  await page.goto('/admin/ai-services')
  const admin = await page.getByRole('navigation', { name: '管理后台' }).getByRole('link', { name: 'AI 服务配置' }).evaluate(el => ({ height: getComputedStyle(el).height, radius: getComputedStyle(el).borderRadius, fontSize: getComputedStyle(el).fontSize }))
  expect(admin).toEqual(personal)
  expect(personal).toEqual({ fontSize: '14px', height: '32px', radius: '6px' })
})

test('a new user connects image generation with guidance and switches the selected service', async ({ page }) => {
  await setup(page, 'user')
  let created: Record<string, unknown> | undefined
  let input: Record<string, unknown> | undefined
  const settings = ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 }))
  await page.route('**/api/account/ai-credentials', async route => {
    if (route.request().method() === 'POST') {
      input = route.request().postDataJSON()
      created = { ...pool, id: 'connection', capability: input!.capability, provider: input!.provider, label: input!.label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••1234', createdAt: now, updatedAt: now, providerConfig: { provider: 'google', capability: 'image', allowedModels: [] } }
      settings[0] = { capability: 'image', source: 'user', revision: 1 }
      return route.fulfill({ status: 201, json: { item: created } })
    }
    return route.fulfill({ json: { platform, items: created ? [created] : [], settings } })
  })
  await page.route('**/api/account/ai-credentials/settings/image', async route => { const value = route.request().postDataJSON(); expect(value).toEqual({ source: 'system', expectedRevision: 1 }); settings[0] = { capability: 'image', source: 'system', revision: 2 }; return route.fulfill({ json: { item: settings[0] } }) })
  await page.goto('/account/ai-credentials')
  await expect(page.getByRole('heading', { name: 'AI 服务', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '连接服务商', exact: true })).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'AI 服务', exact: true })).toHaveCSS('font-size', '16px')
  await page.screenshot({ path: 'temp/settings-redesign/ai-services-desktop.png', fullPage: true })
  await page.getByRole('button', { name: '连接服务商', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^图片生成/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByRole('radio', { name: /Google AI Studio/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await expect(dialog.getByRole('link', { name: '前往获取 API 密钥' })).toHaveAttribute('href', /aistudio/)
  const keyField = dialog.getByLabel('API 密钥', { exact: true })
  await keyField.fill('test-service-key-1234')
  await expect(keyField).toHaveAttribute('type', 'password')
  await expect(dialog.getByRole('button', { name: '显示密码', exact: true })).toHaveCount(1)
  await dialog.getByRole('button', { name: '显示密码', exact: true }).click()
  await expect(keyField).toHaveAttribute('type', 'text')
  await expect(dialog.getByRole('button', { name: '隐藏密码', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: '隐藏密码', exact: true }).click()
  await expect(keyField).toHaveAttribute('type', 'password')
  await expect(keyField).toHaveValue('test-service-key-1234')
  await page.screenshot({ path: 'temp/settings-redesign/connect-desktop.png', fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(input).toMatchObject({ provider: 'google', capability: 'image', activate: true, allowedModels: [] })
  // One switch per purpose: the new connection is in use, and the platform is one click away.
  const imageService = page.getByRole('group', { name: '图片生成' })
  await expect(imageService.getByRole('radio', { name: '我的连接' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByText(`使用「${input!.label as string}」`)).toBeVisible()
  await imageService.getByRole('radio', { name: '平台 AI' }).click()
  await expect(imageService.getByRole('radio', { name: '平台 AI' })).toHaveAttribute('data-state', 'on')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'temp/settings-redesign/ai-services-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('admin service settings handle conflicts, save without any key, and restore environment defaults', async ({ page }) => {
  await setup(page)
  let rejectSave = true
  let revision = 0; let source = 'env'; let saved: Record<string, unknown> | undefined
  const result = () => overviewOf(['google', 'volcengine', 'llm'].map(provider => ({ provider, config, revision: provider === 'google' ? revision : 0, source: provider === 'google' ? source : 'env', channels: [], routes: [] })))
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: result() }))
  await page.route('**/api/admin/system-settings/google', route => {
    if (route.request().method() === 'DELETE') { revision++; source = 'env'; return route.fulfill({ json: result() }) }
    if (rejectSave) { rejectSave = false; return route.fulfill({ status: 409, json: { error: { code: 'SYSTEM_SETTINGS_CONFLICT', message: 'Configuration changed.' } } }) }
    saved = route.request().postDataJSON(); revision++; source = 'database'; return route.fulfill({ json: result() })
  })
  await page.goto('/admin/ai-services')
  // 蘑菇云 opens first; the provider's own settings are under its tab.
  await page.getByRole('tab', { name: /Google/ }).click()
  await page.screenshot({ path: 'temp/settings-redesign/admin-ai-desktop.png', fullPage: true })
  await page.getByRole('group', { name: '常用超时时长' }).getByRole('radio', { name: '5 分钟' }).click()
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('重新加载')
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(page.getByText('后台配置', { exact: true })).toBeVisible()
  expect(saved).not.toHaveProperty('apiKey')
  expect(saved).toMatchObject({ expectedRevision: 0, config: { timeoutMs: 300000 } })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '恢复环境变量' }).click()
  await expect(page.getByRole('button', { name: '恢复环境变量' })).toHaveCount(0)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'temp/settings-redesign/admin-ai-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('language-service limits save liveness time limits and optional model capacity', async ({ page }) => {
  await setup(page)
  const llm = { ...config, mainModel: 'model', providerName: 'test' }
  let saved: any
  const result = () => overviewOf(['google', 'volcengine', 'llm'].map(provider => ({
    provider, config: provider === 'llm' ? llm : config, revision: 0, source: 'env', channels: [], routes: [],
  })))
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: result() }))
  await page.route('**/api/admin/system-settings/llm', route => { saved = route.request().postDataJSON(); return route.fulfill({ json: result() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  await page.getByRole('button', { name: '高级设置', exact: true }).click()
  // Streams are judged by liveness: an hour is the safety net, ten minutes the one-shot limit.
  await expect(page.getByRole('group', { name: '最长输出时间' }).getByRole('radio', { name: '1 小时' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('group', { name: '一次性请求时限' }).getByRole('radio', { name: '10 分钟' })).toHaveAttribute('data-state', 'on')
  await page.getByRole('group', { name: '最长输出时间' }).getByRole('radio', { name: '2 小时' }).click()
  await page.getByRole('group', { name: '输出上限' }).getByRole('radio', { name: '自定义' }).click()
  await page.getByRole('spinbutton', { name: '输出上限' }).fill('4096')
  await page.getByRole('group', { name: '上下文容量' }).getByRole('radio', { name: '自定义' }).click()
  await page.getByRole('spinbutton', { name: '上下文容量' }).fill('32768')
  await expect(page.getByRole('heading', { name: 'Agent 预算', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  // Unset input limits stay unset: the upstream decides, and its rejection is explained to the author.
  await expect.poll(() => saved?.config.llmRequestLimits).toEqual({ maxOutputTokens: 4096, contextWindowTokens: 32768 })
  expect(saved.config.llmExecutionLimits).toMatchObject({ streamTimeoutMs: 7_200_000, oneShotTimeoutMs: 600_000, idleTimeoutMs: 300_000 })
  expect(saved).not.toHaveProperty('apiKey')
})

test('administrators can create users and the legacy platform route redirects to administration', async ({ page }) => {
  await setup(page)
  const users: unknown[] = []; let created: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/admin/users', route => {
    if (route.request().method() === 'POST') { created = route.request().postDataJSON(); const item = { ...user, ...created, id: 'new-user', accountId: 'new-account', accountCreditBalance: 1000, accountRiskStatus: 'normal', accountStatus: 'active', riskStatus: 'normal', sessionCount: 0, status: 'active' }; users.push(item); return route.fulfill({ status: 201, json: { item } }) }
    return route.fulfill({ json: { items: users, limit: 20, offset: 0, totalCount: users.length } })
  })
  await page.route('**/api/platform/ai-settings/readiness', route => route.fulfill({ json: { item: { settings: platform, missingByCapability: { image: 2, video: 1, llm: 2 }, invalidByCapability: { image: 0, video: 0, llm: 0 }, activeSystemTaskCount: 0 } } }))
  await page.goto('/admin/users')
  await page.getByRole('button', { name: '创建用户', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('用户名', { exact: true }).fill('new_creator')
  await dialog.getByLabel('初始密码', { exact: false }).fill('new-user-password')
  await page.screenshot({ path: 'temp/settings-redesign/create-user.png', fullPage: true })
  await dialog.getByRole('button', { name: '创建用户', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(created).toMatchObject({ username: 'new_creator', role: 'user' })
  await expect(page.getByRole('table')).toContainText('new_creator')
  await page.goto('/account/platform-ai')
  await expect(page).toHaveURL(/\/admin\/ai-policy/)
  await expect(page.getByRole('heading', { name: 'AI 使用策略', exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/settings-redesign/admin-policy.png', fullPage: true })
})


test('administrators can issue a login link for another administrator and enter the admin console', async ({ page }) => {
  await setup(page)
  const target = { ...user, id: 'target-admin', username: 'target_admin', displayName: '管理员乙' }
  const summary = { accountCreditBalance: 1000, accountRiskStatus: 'normal', accountStatus: 'active', riskStatus: 'normal', sessionCount: 0, status: 'active' }
  const items = [
    { ...user, ...summary, accountId: 'issuer-account' },
    { ...target, ...summary, accountId: 'target-account' },
    { ...target, ...summary, id: 'blocked-admin', username: 'blocked_admin', displayName: '已封禁管理员', accountId: 'blocked-account', status: 'blocked', accountStatus: 'blocked' },
  ]
  const token = 't'.repeat(40)
  const grant = { id: 'grant-admin', targetUserId: target.id, createdByUserId: user.id, reason: '排查管理员工作台问题', createdAt: now, expiresAt: '2099-01-01T00:00:00.000Z' }
  const targetAuth = { user: target, session: { id: 'support-session', userId: target.id, token: 'v'.repeat(40), expiresAt: grant.expiresAt, impersonatedByUserId: user.id } }
  let generated = false
  let redeemed = false
  await page.route(url => url.pathname === '/api/admin/users', route => route.fulfill({ json: { items, limit: 20, offset: 0, totalCount: items.length } }))
  await page.route(`**/api/admin/users/${target.id}/impersonation`, async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ expiresInMinutes: 15, reason: grant.reason })
      generated = true
      return route.fulfill({ status: 201, json: { item: { ...grant, token } } })
    }
    return route.fulfill({ json: { items: generated ? [grant] : [] } })
  })
  await page.route('**/api/auth/impersonate', async route => {
    expect(route.request().postDataJSON()).toEqual({ token })
    redeemed = true
    await route.fulfill({ json: targetAuth })
  })
  await page.goto('/admin/users')
  const table = page.getByRole('table')
  for (const name of [user.displayName, target.displayName]) {
    await table.getByRole('row').filter({ hasText: name }).getByRole('button', { name: '用户操作' }).click()
    await expect(page.getByRole('menuitem', { name: '登录链接' })).toBeVisible()
    await page.keyboard.press('Escape')
  }
  await table.getByRole('row').filter({ hasText: '已封禁管理员' }).getByRole('button', { name: '用户操作' }).click()
  await expect(page.getByRole('menuitem', { name: '登录链接' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await table.getByRole('row').filter({ hasText: target.displayName }).getByRole('button', { name: '用户操作' }).click()
  await page.getByRole('menuitem', { name: '登录链接' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '生成登录链接' })).toBeVisible()
  await dialog.getByLabel('原因', { exact: true }).fill(grant.reason)
  await dialog.getByRole('button', { name: '生成链接', exact: true }).click()
  const link = dialog.getByRole('link', { name: '在新标签页打开' })
  await expect(link).toHaveAttribute('href', new RegExp(`/impersonate/${token}$`))
  await expect(dialog.getByRole('button', { name: '复制链接' })).toBeVisible()

  await page.route('**/api/auth/session', route => route.fulfill({ json: targetAuth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: target } }))
  await page.goto((await link.getAttribute('href'))!)
  await expect(page).toHaveURL(/\/projects$/)
  expect(redeemed).toBe(true)
  await expect(page.getByRole('status').filter({ hasText: '你正通过管理员登录链接以 管理员乙 的身份使用系统。' })).toBeVisible()
  await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '管理后台' }).click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page.getByRole('navigation', { name: '管理后台' })).toBeVisible()
})

for (const role of ['user', 'admin']) {
  for (const entry of ['direct', 'login-redirect']) {
    test(`a signed-out visitor redeems a ${role} login link through ${entry}`, async ({ page }) => {
      await setup(page, role, false)
      const token = 'r'.repeat(43)
      const path = `/impersonate/${token}`
      const target = { ...user, id: 'support-target', displayName: '代登录目标', role }
      const auth = { user: target, session: { id: 'redeemed-session', userId: target.id, token: 'v'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z', impersonatedByUserId: 'issuing-admin' } }
      let redeemCalls = 0
      let completeRedemption = () => {}
      const pending = new Promise<void>(resolve => { completeRedemption = resolve })
      await page.route('**/api/auth/impersonate', async route => {
        redeemCalls++
        expect(route.request().postDataJSON()).toEqual({ token })
        if (redeemCalls > 1) {
          return route.fulfill({ status: 401, json: { error: { code: 'ADMIN_IMPERSONATION_LINK_INVALID', message: 'This link has already been used.' } } })
        }
        await pending
        await route.fulfill({ json: auth })
      })
      await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
      await page.route('**/api/account/me', route => route.fulfill({ json: { user: target } }))
      try {
        await page.goto(entry === 'direct' ? path : `/login?redirect=${encodeURIComponent(path)}`)
        await expect(page.getByRole('heading', { name: '正在进入账号', exact: true })).toBeVisible()
        await expect(page).toHaveURL(new RegExp(`${path}$`))
        await expect(page.getByRole('navigation')).toHaveCount(0)
      } finally {
        completeRedemption()
      }
      await expect(page).toHaveURL(/\/projects$/)
      await expect(page.getByRole('status').filter({ hasText: '以 代登录目标 的身份使用系统' })).toBeVisible()
      const nav = page.getByRole('navigation', { name: '主导航', exact: true })
      await expect(nav.getByRole('link', { name: '管理后台' })).toHaveCount(role === 'admin' ? 1 : 0)
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('mina.auth.session')!))
      expect(stored.user).toMatchObject({ id: target.id, role })
      expect(stored.session.impersonatedByUserId).toBe('issuing-admin')
      expect(redeemCalls).toBe(1)
      await page.reload()
      await expect(page).toHaveURL(/\/projects$/)
      await expect(page.getByRole('status').filter({ hasText: '以 代登录目标 的身份使用系统' })).toBeVisible()
      expect(redeemCalls).toBe(1)
    })
  }
}

test('a signed-out visitor sees an invalid login link error without entering the workspace', async ({ page }) => {
  await setup(page, 'user', false)
  const path = `/impersonate/${'x'.repeat(43)}`
  let redeemCalls = 0
  await page.route('**/api/auth/impersonate', route => {
    redeemCalls++
    return route.fulfill({ status: 401, json: { error: { code: 'ADMIN_IMPERSONATION_LINK_INVALID', message: '该登录链接无效、已被使用或已过期。' } } })
  })
  await page.goto(path)
  await expect(page.getByText('该登录链接无效、已被使用或已过期。', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${path}$`))
  await expect(page.getByRole('navigation')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('mina.auth.session'))).toBeNull()
  expect(redeemCalls).toBe(1)
  await page.getByRole('button', { name: '前往登录页' }).click()
  await expect(page).toHaveURL(/\/login$/)
})

test('a signed-out visitor still needs to log in for protected pages and their redirects', async ({ page }) => {
  await setup(page, 'user', false)
  await page.goto('/admin/users')
  await expect(page).toHaveURL(/\/login\?redirect=%2Fadmin%2Fusers$/)
  await page.goto('/login?redirect=%2Fprojects')
  await expect(page).toHaveURL(/\/login\?redirect=%2Fprojects$/)
})

test('model picker saves custom options for reuse and separates catalogue creation from applying settings', async ({ page }) => {
  await setup(page)
  const items = [
    { provider: 'google', capability: 'image', modelId: 'gemini-3.1-flash-image-preview', label: 'Gemini 3.1 Flash Image', origin: 'builtin' },
    { provider: 'google', capability: 'video', modelId: 'veo-3.1-generate-preview', label: 'Veo 3.1', origin: 'builtin' },
  ]
  let saved: Record<string, unknown> | undefined
  let imageModels: string[] = []; let revision = 0
  const result = () => overviewOf(['google', 'volcengine', 'llm'].map(provider => ({ provider, config: { ...config, imageModels }, revision, source: revision ? 'database' : 'env', channels: [], routes: [] })))
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: result() }))
  await page.route('**/api/admin/system-settings/models', route => {
    if (route.request().method() === 'POST') { const input = route.request().postDataJSON(); items.push({ ...input, origin: 'custom' }); return route.fulfill({ status: 201, json: { items } }) }
    return route.fulfill({ json: { items } })
  })
  await page.route('**/api/admin/system-settings/google', route => { saved = route.request().postDataJSON(); imageModels = (saved!.config as { imageModels: string[] }).imageModels; revision++; return route.fulfill({ json: result() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /Google/ }).click()
  const picker = page.getByRole('combobox', { name: '图片生成', exact: true })
  await picker.click()
  await expect(page.getByRole('option', { name: /Gemini 3.1 Flash Image/ })).toBeVisible()
  await expect(page.getByRole('option', { name: /Veo 3.1/ })).toHaveCount(0)
  await page.screenshot({ path: 'temp/settings-redesign/model-picker-desktop.png', fullPage: true })
  await page.getByRole('option', { name: /Gemini 3.1 Flash Image/ }).click()
  await page.getByPlaceholder('搜索名称或输入模型 ID').fill('custom-image-v2')
  await page.getByRole('option', { name: '添加并选择“custom-image-v2”' }).click()
  expect(saved).toBeUndefined()
  await expect(picker).toContainText('已选择 2 个模型')
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(picker).toContainText('已选择 2 个模型')
  expect(saved).toMatchObject({ config: { imageModels: ['gemini-3.1-flash-image-preview', 'custom-image-v2'] } })
  await page.reload()
  await page.getByRole('tab', { name: /Google/ }).click()
  await picker.click()
  await page.getByPlaceholder('搜索名称或输入模型 ID').fill('custom-image-v2')
  await expect(page.getByRole('option', { name: 'custom-image-v2', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await picker.click()
  await page.screenshot({ path: 'temp/settings-redesign/model-picker-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})


test('failed connection tests show a persistent reason and never show a success toast', async ({ page }) => {
  await setup(page, 'user')
  let lastErrorCode: string | undefined
  const connection = () => ({ ...pool, id: 'connection', provider: 'google', capability: 'image', label: 'My Google', state: 'active', verificationStatus: lastErrorCode ? 'invalid' : 'unverified', lastErrorCode, keyPreview: '••••1234', createdAt: now, updatedAt: now, providerConfig: { provider: 'google', capability: 'image', allowedModels: [] } })
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [connection()], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  await page.route('**/api/account/ai-credentials/connection/verify', route => { lastErrorCode = 'AI_PROVIDER_AUTH_FAILED'; return route.fulfill({ json: { credential: connection(), discoveredModels: [] } }) })
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('401')
  await expect(page.getByText('连接测试通过', { exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByText(/密钥验证失败（401）/)).toBeVisible()
  await page.screenshot({ path: 'temp/settings-redesign/connection-failure.png', fullPage: true })
})

test('a rejected LLM address is explained beside the address field', async ({ page }) => {
  await setup(page, 'user')
  await page.route('**/api/account/ai-credentials', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 422, json: { error: { code: 'AI_CREDENTIAL_ENDPOINT_REJECTED', message: '此地址使用了非标准端口。个人服务连接仅支持 HTTPS 的 443 端口，请使用服务商的标准接口地址。' } } })
    : route.fulfill({ json: { platform, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^大语言模型/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('test-service-key-1234')
  await dialog.getByLabel('API 基础地址', { exact: true }).fill('https://proxy.example.test:8443/v1')
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog.getByRole('alert')).toContainText('443')
  await expect(dialog.getByLabel('API 基础地址', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  await dialog.getByLabel('API 基础地址', { exact: true }).fill('https://proxy.example.test/v1')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
})

test('workspace navigation groups destinations and quick navigation respects administrator visibility', async ({ page }) => {
  await setup(page, 'user')
  await page.goto('/projects')
  const nav = page.getByRole('navigation', { name: '主导航', exact: true })
  await expect(nav.getByRole('link', { name: '剧本工作台' })).toHaveCSS('height', '32px')
  await expect(nav.getByRole('link', { name: '管理后台' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: '账户设置' })).toBeVisible()
  await page.screenshot({ path: 'temp/settings-redesign/workspace-navigation.png', fullPage: true })
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder('搜索页面或设置…').fill('登录')
  await dialog.getByRole('option', { name: '登录与安全', exact: true }).click()
  await expect(page).toHaveURL(/account\/password/)
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: /快速跳转/ }).click()
  await dialog.getByPlaceholder('搜索页面或设置…').fill('管理后台')
  await expect(dialog.getByRole('option')).toHaveCount(0)
  await expect(dialog.getByText('没有匹配的页面')).toBeVisible()
})

test('the service switch works from the keyboard, and the last connection in use cannot be deleted until the purpose switches', async ({ page }) => {
  await setup(page, 'user')
  const connection = { ...pool, id: 'delete-connection', capability: 'llm', provider: 'openai_compatible', label: '我的写作服务', state: 'active', verificationStatus: 'verified', keyPreview: '…1234', createdAt: now, updatedAt: now, providerConfig: { capability: 'llm', provider: 'openai_compatible', baseUrl: 'https://example.test/v1', mainModel: 'writer', supportsStructuredOutputs: true } }
  let items = [connection]
  let settings = ['image', 'video', 'llm'].map(capability => capability === 'llm' ? { capability, source: 'user', revision: 1 } : { capability, source: 'system', revision: 0 })
  let deletes = 0
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items, settings } }))
  await page.route('**/api/account/ai-credentials/settings/llm', route => {
    expect(route.request().postDataJSON()).toEqual({ source: 'system', expectedRevision: 1 })
    settings = settings.map(item => item.capability === 'llm' ? { capability: 'llm', source: 'system', revision: 2 } : item)
    return route.fulfill({ json: { item: settings[2] } })
  })
  await page.route('**/api/account/ai-credentials/delete-connection', route => {
    expect(route.request().method()).toBe('DELETE'); deletes += 1
    if (deletes === 1) return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_SERVER_ERROR', message: '删除暂时失败，请重试' } } })
    items = []; return route.fulfill({ json: { success: true } })
  })
  await page.goto('/account/ai-credentials')
  const more = page.getByRole('button', { name: '管理连接「我的写作服务」的更多操作' })
  await more.click(); await page.getByRole('menuitem', { name: '删除连接', exact: true }).click()
  let dialog = page.getByRole('alertdialog')
  await expect(dialog.getByText(/唯一可用的连接/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: '确认删除' })).toBeDisabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(deletes).toBe(0)
  const service = page.getByRole('group', { name: '大语言模型', exact: true })
  await service.getByRole('radio', { name: '我的连接' }).focus()
  await page.keyboard.press('ArrowLeft')
  // Radix moves roving focus on the next tick; press Space once it has arrived.
  await expect(service.getByRole('radio', { name: '平台 AI' })).toBeFocused()
  await page.keyboard.press('Space')
  await expect(service.getByRole('radio', { name: '平台 AI' })).toHaveAttribute('data-state', 'on')
  await page.screenshot({ path: 'temp/settings-redesign/service-selector.png', fullPage: true })
  await more.click(); await page.getByRole('menuitem', { name: '删除连接', exact: true }).click()
  dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('heading', { name: connection.label, exact: true, includeHidden: true })).toBeVisible()
  await page.screenshot({ path: 'temp/settings-redesign/delete-connection.png', fullPage: true })
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: connection.label, exact: true })).toHaveCount(0)
  // With no connection left, "My connections" cannot be chosen.
  await expect(service.getByRole('radio', { name: '我的连接' })).toBeDisabled()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'AI 服务', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: connection.label, exact: true })).toHaveCount(0)
  expect(deletes).toBe(2)
})

for (const staleMessages of [false, true]) {
  test(`LLM connection renders its test hint and diagnostic with ${staleMessages ? 'older' : 'current'} language modules`, async ({ page }) => {
    test.skip(staleMessages && process.env.MINA_UI_PREVIEW === '1', 'Older-module simulation requires the development module endpoint')
    await setup(page, 'user')
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    let strippedModule = false
    if (staleMessages) {
      await page.route('**/paraglide/messages/_index.js*', async route => {
        const response = await route.fetch()
        const source = await response.text()
        const body = source.replace(/export const (ai_test_llm_hint|ai_test_invalid_chat_response|ai_test_chat_not_found)\b/g, 'const $1')
        strippedModule = body !== source
        await route.fulfill({ response, body })
      })
    }
    let lastErrorCode: string | undefined
    const connection = () => ({ ...pool, id: 'llm-test', capability: 'llm', provider: 'openai_compatible', label: '我的写作服务', state: 'active', verificationStatus: 'unverified', lastErrorCode, keyPreview: '…1234', createdAt: now, updatedAt: now, providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://example.test/v1', mainModel: 'writer', supportsStructuredOutputs: true } })
    await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [connection()], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
    await page.route('**/api/account/ai-credentials/llm-test/verify', route => {
      lastErrorCode = 'AI_PROVIDER_CHAT_NOT_FOUND'
      return route.fulfill({ json: { credential: connection(), discoveredModels: [] } })
    })
    await page.goto('/account/ai-credentials')
    const verify = page.getByRole('button', { name: '测试连接', exact: true })
    await expect(verify).toBeVisible()
    await expect(verify).toHaveAttribute('title', staleMessages ? /费用由服务商收取/ : /检查接口连接与密钥认证.*不调用模型/)
    if (staleMessages) expect(strippedModule).toBe(true)
    await verify.click()
    await expect(page.getByRole('alert')).toContainText(staleMessages ? '暂时无法连接服务商' : '404')
    await page.reload()
    await expect(verify).toBeVisible()
    await expect(page.getByRole('alert')).toContainText(staleMessages ? '暂时无法连接服务商' : '404')
    expect(errors).toEqual([])

    if (!staleMessages && process.env.MINA_UI_PREVIEW !== '1') {
      // Touch only ignored compiler output. The Vite plugin must reload the whole
      // page instead of mixing old locale proxies with a refreshed provider.
      const reloaded = page.waitForEvent('framenavigated', frame => frame === page.mainFrame())
      const timestamp = new Date()
      await utimes(resolve('packages/i18n/src/paraglide/messages/_index.js'), timestamp, timestamp)
      await reloaded
      await expect(verify).toBeVisible({ timeout: 15_000 })
      await expect(page.getByRole('alert')).toContainText('404')
      expect(errors).toEqual([])
    }
  })
}

test('a language connection distinguishes unconfirmed authentication from a successful connection test', async ({ page }) => {
  await setup(page, 'user')
  let verified = false
  let tested = false
  const connection = () => ({ ...pool, id: 'llm-auth-test', capability: 'llm', provider: 'openai_compatible', label: '火山连接', state: 'active',
    verificationStatus: verified ? 'verified' : 'unverified', ...(tested && !verified ? { lastErrorCode: 'AI_PROVIDER_AUTH_UNVERIFIED' } : {}),
    keyPreview: '…1234', createdAt: now, updatedAt: now,
    providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', allowedModels: [], supportsStructuredOutputs: true } })
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [connection()], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  await page.route('**/api/account/ai-credentials/llm-auth-test/verify', route => {
    if (tested) verified = true
    tested = true
    return route.fulfill({ json: { credential: connection(), discoveredModels: [] } })
  })
  await page.goto('/account/ai-credentials')
  const card = page.locator('article').filter({ has: page.getByRole('heading', { name: '火山连接', exact: true }) })
  const verify = card.getByRole('button', { name: '测试连接', exact: true })
  await expect(verify).toHaveAttribute('title', /不调用模型或生成内容/, { timeout: 15_000 })
  await verify.click()
  await expect(card).toContainText('接口已连通，但服务商的响应无法确认密钥是否通过认证')
  await expect(card.getByRole('alert')).toHaveCount(0)
  await expect(card.getByText('已验证', { exact: true })).toHaveCount(0)
  await verify.click()
  await expect(card.getByText('已验证', { exact: true })).toBeVisible()
  await expect(card).not.toContainText('无法确认密钥')
})

test('a new language connection has no account defaults; platform defaults remain in administration', async ({ page }) => {
  await setup(page, 'admin')
  let created: Record<string, unknown> | undefined
  await page.route('**/api/account/ai-credentials', route => route.request().method() === 'POST'
    ? (created = route.request().postDataJSON(), route.fulfill({ status: 201, json: { item: { ...pool, id: 'llm', capability: 'llm', provider: 'openai_compatible', label: 'x', state: 'active', verificationStatus: 'unverified', keyPreview: '…1234', createdAt: now, updatedAt: now,
        providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://api.example.test/v1', mainModel: 'glm-5.2', chatModel: 'gemini-3.7-flash', supportsStructuredOutputs: true } } } }))
    : route.fulfill({ json: { platform, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^大语言模型/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('test-service-key-1234')
  await dialog.getByLabel('API 基础地址', { exact: true }).fill('https://api.example.test/v1')
  await expect(dialog.getByRole('combobox', { name: '画布与制片工作台', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: '剧本工作台', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: '配置默认模型' })).toHaveAttribute('href', '/account/agent')
  await page.screenshot({ path: 'temp/llm-uses/account-connection.png' })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect.poll(() => created).toMatchObject({ allowedModels: [], provider: 'openai_compatible' })
  expect(created).not.toHaveProperty('mainModel')
  expect(created).not.toHaveProperty('chatModel')

  const llm = { ...config, mainModel: 'glm-5.2', providerName: 'test' }
  let saved: { config: Record<string, unknown> } | undefined
  const result = () => overviewOf(['google', 'volcengine', 'llm'].map(provider => ({ provider, config: provider === 'llm' ? llm : config, revision: 0, source: 'env', channels: [], routes: [] })))
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: result() }))
  await page.route('**/api/admin/system-settings/llm', route => { saved = route.request().postDataJSON(); return route.fulfill({ json: result() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  await expect(page.getByRole('combobox', { name: '画布与制片工作台' })).toHaveText('与剧本工作台相同')
  await expect(page.getByRole('combobox', { name: '剧本工作台' })).toHaveText('glm-5.2')
  await page.getByRole('combobox', { name: '画布与制片工作台' }).click()
  await page.getByPlaceholder('搜索名称或输入模型 ID').fill('gemini-3.7-flash')
  await page.getByRole('option', { name: /gemini-3.7-flash/ }).click()
  await expect(page.getByRole('combobox', { name: '画布与制片工作台' })).toHaveText('gemini-3.7-flash')
  await page.screenshot({ path: 'temp/llm-uses/admin-llm.png' })
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => saved?.config).toMatchObject({ chatModel: 'gemini-3.7-flash', mainModel: 'glm-5.2' })
})

test('editing connection support preserves legacy values and never changes account defaults', async ({ page }) => {
  await setup(page, 'user')
  const llm = (config: Record<string, unknown> = {}) => ({ ...pool, id: 'llm', capability: 'llm', provider: 'openai_compatible', label: '写作服务', state: 'active', verificationStatus: 'verified', keyPreview: '…1234',
    createdAt: now, updatedAt: now, providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://api.example.test/v1', mainModel: 'glm-5.2', supportsStructuredOutputs: true, ...config } })
  let current = llm()
  const updates: Record<string, unknown>[] = []
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [current], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: capability === 'llm' ? 'user' : 'system', revision: 0 })) } }))
  await page.route('**/api/account/ai-credentials/llm', route => {
    const input = route.request().postDataJSON() as { newVersion?: Record<string, unknown> }
    updates.push(input)
    if (input.newVersion) current = llm({ ...input.newVersion })
    return route.fulfill({ json: { item: current } })
  })
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '管理连接', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('只改模型、名称等设置时可以留空')).toBeVisible()
  // A new address needs the key again: the saved one is never sent somewhere new.
  await dialog.getByLabel('API 基础地址', { exact: true }).fill('https://elsewhere.example.test/v1')
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog.getByRole('alert')).toContainText('接口地址变了，请重新输入 API 密钥')
  expect(updates).toEqual([])
  await dialog.getByLabel('API 基础地址', { exact: true }).fill('https://api.example.test/v1')
  await dialog.getByRole('combobox', { name: '限制此连接可调用的模型' }).click()
  await page.getByRole('option', { name: /Claude Sonnet 5.5/ }).click()
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(updates[0]!.newVersion).toMatchObject({ mainModel: 'glm-5.2', allowedModels: ['claude-sonnet-5-5'] })
  expect(updates[0]!.newVersion).not.toHaveProperty('apiKey')
})
