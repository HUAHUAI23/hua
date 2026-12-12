import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-09T08:00:00.000Z'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const config = { mainModel: '', chatModel: '', fastModel: '', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }
const pool = { weight: 100, health: { state: 'healthy', failures: 0 } }
const shots = 'temp/provider-endpoints'

async function signIn(page: Page) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: true, smsRegistrationEnabled: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

async function mockCredentials(page: Page, onCreate: (input: Record<string, unknown>) => void) {
  await page.route('**/api/account/ai-credentials', async route => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON() as Record<string, unknown>
      onCreate(input)
      const { apiKey: _key, label, activate: _activate, ...providerConfig } = input
      return route.fulfill({ status: 201, json: { item: { ...pool, id: 'relay', capability: input.capability, provider: input.provider, label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••7890', createdAt: now, updatedAt: now, providerConfig } } })
    }
    return route.fulfill({ json: { platform, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } })
  })
}

async function openConnect(page: Page, capability: RegExp, provider: RegExp) {
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: capability }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByRole('radio', { name: provider }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  return dialog
}

test('a user connects a Volcengine video relay whose task API lives on its own paths', async ({ page }) => {
  await signIn(page)
  let input: Record<string, unknown> | undefined
  await mockCredentials(page, value => { input = value })
  const dialog = await openConnect(page, /^视频生成/, /^Volcengine/)
  // The provider's own API is the default: a key is all it needs, and its fixed address is only named.
  await expect(dialog.getByRole('radio', { name: /^官方/ })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByText('请求发往官方地址 ark.cn-beijing.volces.com')).toBeVisible()
  // Custom paths only exist for a relay; on the official API there is nothing to move.
  const toggle = dialog.getByRole('button', { name: /自定义接口路径/ })
  await expect(toggle).toHaveCount(0)
  await page.screenshot({ path: `${shots}/byok-official.png`, fullPage: true })

  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('relay-key-1234567890')
  const address = dialog.getByLabel(/^接口地址/)
  await address.fill('https://relay.example.test/volcengine/v3')
  await expect(toggle).toBeVisible()
  // Most relays serve the official paths, so the fields stay folded away until asked for.
  await expect(dialog.getByLabel('提交视频任务', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/byok-relay.png`, fullPage: true })
  await toggle.click()

  const submit = dialog.getByLabel('提交视频任务', { exact: true })
  const query = dialog.getByLabel('查询视频任务', { exact: true })
  await expect(dialog.getByLabel('图片生成', { exact: true })).toHaveCount(0)
  // The relay's host is named once, in full; the grey path is the whole one used today.
  await expect(dialog.getByText('relay.example.test', { exact: true })).toHaveCount(1)
  await expect(dialog.getByText('请从域名后的第一个 / 开始填写完整路径', { exact: false })).toBeVisible()
  await expect(submit).toHaveAttribute('placeholder', '/volcengine/v3/contents/generations/tasks')
  await expect(query).toHaveAttribute('placeholder', '/volcengine/v3/contents/generations/tasks/{id}')

  // A path too long for its field shows in full on hover.
  await query.hover()
  await expect(page.getByRole('tooltip').getByText('/volcengine/v3/contents/generations/tasks/{id}')).toBeVisible()

  // A full address copied from the relay's docs is cut down to its path on the same host.
  await submit.fill('https://relay.example.test/v1/videos/generations')
  await expect(submit).toHaveValue('/v1/videos/generations')
  await expect(dialog.getByText('需与提交路径一起填写，建议')).toBeVisible()
  await expect(query).not.toHaveAttribute('aria-invalid', 'true')
  await page.screenshot({ path: `${shots}/byok-suggestion.png`, fullPage: true })
  await dialog.getByRole('button', { name: '使用', exact: true }).click()
  await expect(query).toHaveValue('/v1/videos/generations/{id}')

  await dialog.getByRole('button', { name: '添加映射' }).click()
  await dialog.getByRole('combobox', { name: '平台模型 1' }).click()
  await page.getByRole('option', { name: /^Seedance 2\.0 doubao/ }).click()
  await dialog.getByLabel('中转站的模型名 1', { exact: true }).fill('seedance-2.0')
  await page.screenshot({ path: `${shots}/byok-volcengine-video.png`, fullPage: true })

  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(input).toMatchObject({
    provider: 'volcengine', upstream: 'custom', capability: 'video', apiKey: 'relay-key-1234567890', baseUrl: 'https://relay.example.test/volcengine/v3',
    endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' },
    modelAliases: { 'doubao-seedance-2-0-260128': 'seedance-2.0' },
  })
})

test('paths that cannot work block saving with the reason under the field', async ({ page }) => {
  await signIn(page)
  let input: Record<string, unknown> | undefined
  await mockCredentials(page, value => { input = value })
  const dialog = await openConnect(page, /^视频生成/, /^Volcengine/)
  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('relay-key-1234567890')
  // A long API gateway host still reads in full and leaves the fields their width.
  await dialog.getByLabel(/^接口地址/).fill('https://selnhlt77di4ghkfr0ktn.apigateway-cn-guangzhou.volceapi.com/api/v3')
  await dialog.getByRole('button', { name: /自定义接口路径/ }).click()
  // Another server cannot hide behind a path.
  await dialog.getByLabel('提交视频任务', { exact: true }).fill('https://elsewhere.example/v1/videos/generations')
  await expect(dialog.getByText('这个地址不在 selnhlt77di4ghkfr0ktn.apigateway-cn-guangzhou.volceapi.com 上', { exact: false })).toBeVisible()
  await dialog.getByLabel('提交视频任务', { exact: true }).fill('/v1/videos/generations')
  await dialog.getByLabel('查询视频任务', { exact: true }).fill('/v1/videos/generations')
  await expect(dialog.getByText('查询路径需要包含 {id}，用来放入任务 ID。')).toBeVisible()
  await page.screenshot({ path: `${shots}/byok-invalid.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toBeVisible()
  // Clearing the relay leaves the paths without a host: they stay visible and say why.
  await dialog.getByLabel(/^接口地址/).fill('')
  await expect(dialog.getByText('自定义路径只用于中转站', { exact: false })).toBeVisible()
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toBeVisible()
  expect(input).toBeUndefined()
})

test('a Google connection can rename models through a relay', async ({ page }) => {
  await signIn(page)
  let input: Record<string, unknown> | undefined
  await mockCredentials(page, value => { input = value })
  const dialog = await openConnect(page, /^图片生成/, /^Google/)
  // Google has no named relay yet: its own API, or any compatible relay.
  await expect(dialog.getByRole('radio')).toHaveText([/^官方/, /^其他中转/])
  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('google-key-1234567890')
  await dialog.getByLabel(/^接口地址/).fill('https://relay.example.test/gemini')
  // Google relays rename models too, so the mapping is offered for Google as well.
  await dialog.getByRole('button', { name: '添加映射' }).click()
  await dialog.getByRole('combobox', { name: '平台模型 1' }).click()
  await page.getByRole('option', { name: /Gemini 3 Pro Image/ }).click()
  await dialog.getByLabel('中转站的模型名 1', { exact: true }).fill('nano-banana-pro')
  await page.screenshot({ path: `${shots}/byok-google.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(input).toMatchObject({ provider: 'google', upstream: 'custom', capability: 'image', baseUrl: 'https://relay.example.test/gemini', modelAliases: { 'gemini-3-pro-image-preview': 'nano-banana-pro' } })
  expect(input).not.toHaveProperty('endpoints')
})

test('an admin channel keeps its custom paths right under its address', async ({ page }) => {
  await signIn(page)
  let created: Record<string, unknown> | undefined
  const overview = () => ({ encryptionAvailable: true, traffic: { scope: 'replica', windowMinutes: 60 }, items: (['google', 'volcengine', 'openai', 'llm'] as const).map(provider => ({
    provider, revision: 0, source: 'env', config, routes: [], channels: provider === 'volcengine' && created ? [{
      id: 'relay', provider, upstream: created.upstream, name: String(created.name), baseUrl: String(created.baseUrl), keyPreview: '••••7890', models: [], modelAliases: {}, endpoints: created.endpoints,
      weight: 100, enabled: true, position: 0, origin: 'database', revision: 1, health: { state: 'healthy', failures: 0 }, traffic: { success: 0, failure: 0 },
    }] : [],
  })) })
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/admin/system-settings/volcengine/channels', route => { created = route.request().postDataJSON(); return route.fulfill({ status: 201, json: overview() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /Volcengine|火山/ }).click()
  await page.getByRole('button', { name: '添加连接' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('名称').fill('天翼云中转')
  await dialog.getByLabel('API 密钥', { exact: true }).fill('relay-admin-key-1234567890')
  await dialog.getByLabel('接口地址').fill('https://relay.example.test/volcengine/v3')
  await dialog.getByRole('button', { name: /自定义接口路径/ }).click()
  // A platform channel serves images and videos alike, so every request is offered.
  await expect(dialog.getByLabel('图片生成', { exact: true })).toHaveAttribute('placeholder', '/volcengine/v3/images/generations')
  await dialog.getByLabel('提交视频任务', { exact: true }).fill('/v1/videos/generations')
  await dialog.getByRole('button', { name: '使用', exact: true }).click()
  await page.screenshot({ path: `${shots}/admin-channel.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(created).toMatchObject({
    upstream: 'custom', name: '天翼云中转', baseUrl: 'https://relay.example.test/volcengine/v3',
    endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' },
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('a relay without a model list reads as reachable, and every connection message shows in full', async ({ page }) => {
  await signIn(page)
  const credential = (id: string, label: string, lastErrorCode: string) => ({
    ...pool, id, capability: 'image', provider: 'volcengine', label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••59f5',
    lastErrorCode, createdAt: now, updatedAt: now,
    providerConfig: { provider: 'volcengine', capability: 'image', allowedModels: [], modelAliases: {}, baseUrl: 'https://relay.example.test/volcengine/v3' },
  })
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [
    credential('relay', '蘑菇云-火山图片', 'AI_PROVIDER_MODELS_UNLISTED'),
    credential('broken', '天翼云', 'AI_PROVIDER_MODELS_NOT_FOUND'),
  ], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'user', revision: 0 })) } }))
  await page.goto('/account/ai-credentials')
  const relay = page.locator('article').filter({ hasText: '蘑菇云-火山图片' })
  // Reachable is not a failure: a quiet label and note, no alert.
  await expect(relay.getByText('已连通', { exact: true })).toBeVisible()
  await expect(relay.getByText('上次测试未通过')).toHaveCount(0)
  await expect(relay.getByRole('alert')).toHaveCount(0)
  await expect(relay.getByText('首次生成成功后会显示为已验证', { exact: false })).toBeVisible()
  // A long message wraps instead of being cut off.
  const message = page.locator('article').filter({ hasText: '天翼云' }).getByRole('alert')
  await expect(message).toBeVisible()
  expect(await message.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/byok-list.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await message.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/byok-list-mobile.png`, fullPage: true })
})
