import { expect, test, type Page } from '@playwright/test'

import { languageModelCatalog } from './language-model-catalog.fixture'

/**
 * Channels (渠道): a provider's connections come from its own API or any compatible relay, and
 * 蘑菇云 — an all-in-one relay — has an entry of its own where one key opens images, video and
 * language models. Its addresses, model names and models are already set; only a key is typed.
 */
const now = '2026-10-10T08:00:00.000Z'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const config = { mainModel: 'gpt-5.5', chatModel: 'gpt-5.5', fastModel: 'gpt-5.5-mini', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }
const healthy = { state: 'healthy', failures: 0 }
const shots = 'temp/ai-upstreams'
const relayModels = ['gpt-5.5', 'gpt-5.5-mini', 'gpt-5.5-mini-relay', 'claude-sonnet-5', 'deepseek-v4', 'deepseek-v4.1-flash']

async function signIn(page: Page, role = 'admin') {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { ...user, role } }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: auth.user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: true, smsRegistrationEnabled: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route('**/api/ai-upstreams/mogu/portal', route => route.fulfill({ json: { url: 'https://751855.wengaocloud.com/' } }))
  await page.route('**/api/admin/ai-upstreams/mogu', route => route.fulfill({ json: { revision: 0, config: { portalUrl: 'https://751855.wengaocloud.com/', defaultInviteCode: '' } } }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/language-models', route => route.fulfill({ json: { items: languageModelCatalog() } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

/** 蘑菇云 registration settings by connection: what the form saved after the key. */
async function reviewBindings(page: Page, scope: 'admin' | 'account') {
  const saved = new Map<string, Record<string, unknown>>()
  const type = scope === 'admin' ? 'platform_channel' : 'account_credential'
  const view = (id: string) => ({ connection: { type, id }, upstream: 'mogu', config: {}, status: 'ready', spaceLabel: '751855.wengaocloud.com', checkedAt: now })
  const base = scope === 'admin' ? '/api/admin/media-review/bindings' : '/api/media-review/bindings'
  await page.route(url => url.pathname.startsWith(base), route => {
    const id = new URL(route.request().url()).pathname.slice(base.length + 1)
    if (!id) return route.fulfill({ json: { items: [...saved.keys()].map(view) } })
    saved.set(id, route.request().postDataJSON())
    return route.fulfill({ json: { item: view(id) } })
  })
  return saved
}

const channel = (id: string, provider: string, name: string, upstream: string | undefined, overrides: Record<string, unknown> = {}) => ({
  id, provider, ...(upstream ? { upstream } : {}), name, baseUrl: '', siteUrls: {}, keyPreview: `••••${id.slice(-4)}`, models: [], modelAliases: {}, endpoints: {},
  weight: 100, enabled: true, position: 0, origin: 'database', revision: 1, health: healthy, traffic: { success: 0, failure: 0 }, updatedAt: now, ...overrides,
})

test('admin: configure the Mogu portal and default code with a link preview', async ({ page }) => {
  await signIn(page)
  let settings = { revision: 0, config: { portalUrl: 'https://751855.wengaocloud.com/', defaultInviteCode: '' } }
  const saves: unknown[] = []
  await page.route('**/api/admin/ai-upstreams/mogu', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      saves.push(body)
      settings = { revision: settings.revision + 1, config: body.config }
    }
    return route.fulfill({ json: settings })
  })
  await page.route('**/api/ai-upstreams/mogu/portal', route => {
    const url = new URL(settings.config.portalUrl)
    if (settings.config.defaultInviteCode) url.searchParams.set('invite_code', settings.config.defaultInviteCode)
    return route.fulfill({ json: { url: url.toString() } })
  })
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: {
    encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 },
    items: ['google', 'volcengine', 'openai', 'llm'].map(provider => ({ provider, revision: 0, source: 'env', config, routes: [], channels: [] })),
  } }))
  await page.goto('/admin/ai-services')
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: '蘑菇云访问与邀请' }) })
  const address = form.getByRole('textbox', { name: '访问链接', exact: true })
  const code = form.getByRole('textbox', { name: '默认邀请码', exact: true })
  await expect(address).toHaveValue('https://751855.wengaocloud.com/')
  await expect(form.getByRole('button', { name: '保存更改' })).toBeDisabled()
  await address.fill('https://mogu.example/login?from=mina')
  await code.fill('BEE877GXFNW8')
  const expected = 'https://mogu.example/login?from=mina&invite_code=BEE877GXFNW8'
  await expect(form.getByRole('link')).toHaveAttribute('href', expected)
  expect(await address.evaluate(element => {
    const style = getComputedStyle(element)
    return { height: style.height, fontSize: style.fontSize, radius: style.borderRadius }
  })).toEqual({ height: '32px', fontSize: '14px', radius: '6px' })
  await page.screenshot({ path: `${shots}/admin-mogu-referral-desktop.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await code.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/admin-mogu-referral-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await form.getByRole('button', { name: '保存更改' }).click()
  await expect(form.getByRole('button', { name: '保存更改' })).toBeDisabled()
  expect(saves).toEqual([{ expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login?from=mina', defaultInviteCode: 'BEE877GXFNW8' } }])
  await page.getByRole('button', { name: '添加蘑菇云密钥' }).click()
  await expect(page.getByRole('dialog').getByRole('link', { name: '前往获取 API 密钥' })).toHaveAttribute('href', expected)
})

test('admin: 蘑菇云 is a tab of its own where one key opens every use', async ({ page }) => {
  await signIn(page)
  const own = [
    channel('official', 'volcengine', 'Volcengine · 官方', 'volcengine', { weight: 60, traffic: { success: 320, failure: 1 }, lastSuccessAt: now }),
    channel('relay', 'volcengine', '备用中转', 'custom', { weight: 10, baseUrl: 'https://relay.example.test/api/v3' }),
  ]
  let bundle: Record<string, unknown> | undefined
  const bundleChannels = () => bundle ? [
    channel('b-image', 'volcengine', '蘑菇云', 'mogu', { bundleId: 'b1', keyPreview: '••••7890', models: ['doubao-seedream-5-0-pro-260628'] }),
    channel('b-video', 'volcengine', '蘑菇云', 'mogu', { bundleId: 'b1', keyPreview: '••••7890', models: ['doubao-seedance-2-0-260128'] }),
    channel('b-gpt', 'openai', '蘑菇云', 'mogu', { bundleId: 'b1', keyPreview: '••••7890', models: ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] }),
    channel('b-llm', 'llm', '蘑菇云', 'mogu', { bundleId: 'b1', keyPreview: '••••7890', baseUrl: 'https://751855.wengaocloud.com/v1', modelAliases: { 'gpt-5.5': 'legacy-name' } }),
  ] : []
  const routes = [{ model: 'doubao-seedream-5-0-pro-260628', capability: 'image', custom: false, weights: { official: 60, relay: 10 } }]
  const overview = () => ({ encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 }, items: (['google', 'volcengine', 'openai', 'llm'] as const).map(provider => ({
    provider, revision: 0, source: 'env', config, routes: provider === 'volcengine' ? routes : [],
    channels: [...provider === 'volcengine' ? own : [], ...bundleChannels().filter(item => item.provider === provider)],
  })) })
  const discovered: Record<string, unknown>[] = []
  const registered = await reviewBindings(page, 'admin')
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/bundles', route => { bundle = route.request().postDataJSON(); return route.fulfill({ status: 201, json: overview() }) })
  await page.route('**/api/admin/system-settings/bundles/models', route => { discovered.push(route.request().postDataJSON()); return route.fulfill({ json: { models: relayModels } }) })
  await page.goto('/admin/ai-services')

  // 蘑菇云 comes first and is open by default; nothing added yet.
  const tabs = page.getByRole('tablist', { name: 'AI 服务配置' }).getByRole('tab')
  await expect(tabs.first()).toHaveText(/^蘑菇云/)
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('还没有接入蘑菇云。', { exact: false })).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-mogu-empty.png`, fullPage: true })

  await page.getByRole('button', { name: '添加蘑菇云密钥' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('link', { name: '前往获取 API 密钥' })).toHaveAttribute('href', 'https://751855.wengaocloud.com/')
  const uses = dialog.getByRole('group', { name: '开通的用途' }).getByRole('checkbox')
  await expect(uses).toHaveText([/^图片生成/, /^视频生成/, /^大语言模型/])
  for (const use of await uses.all()) await expect(use).toHaveAttribute('aria-checked', 'true')
  // Addresses and real-person registration wait under Advanced; one key serves every use.
  await expect(dialog.getByLabel('大语言模型地址')).toHaveCount(0)
  await dialog.getByLabel('API 密钥', { exact: true }).fill('mogu-admin-key-1234567890')
  // The connection uses the shared catalogue; there is no second mapping editor or model discovery.
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  await expect(dialog.getByText('此连接的模型别名映射', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/admin-mogu-add.png`, fullPage: true })
  await dialog.getByRole('button', { name: '高级设置' }).click()
  await expect(dialog.getByLabel('大语言模型地址')).toHaveValue('https://751855.wengaocloud.com/v1')
  await expect(dialog.getByText('按用途使用不同密钥')).toHaveCount(0)
  await expect(dialog.getByRole('switch', { name: /真人素材备案/ })).toBeChecked()
  await page.screenshot({ path: `${shots}/admin-mogu-advanced.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(bundle).toEqual({ upstream: 'mogu', uses: ['image', 'video', 'llm'], name: '蘑菇云', apiKey: 'mogu-admin-key-1234567890' })
  expect(discovered).toEqual([])
  // Real-person registration is on for the key's video connection, with nothing to fill in.
  expect([...registered]).toEqual([['b-video', { upstream: 'mogu', config: {} }]])

  const panel = page.getByRole('tabpanel')
  const row = panel.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '蘑菇云' }) })
  await expect(row.getByText('图片生成', { exact: true })).toBeVisible()
  await expect(row.getByText('大语言模型', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-mogu-list.png`, fullPage: true })

  // Under each provider, the channels a key opened say so and are managed in its tab's form.
  await page.getByRole('tab', { name: /Volcengine/ }).click()
  const list = page.getByRole('region', { name: /^连接/ })
  await expect(list.getByText('蘑菇云 · 视频生成', { exact: true })).toBeVisible()
  await expect(list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '备用中转' }) }).getByText('其他中转', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-volcengine.png`, fullPage: true })
  await list.getByRole('button', { name: '「蘑菇云」的更多操作' }).first().click()
  await expect(page.getByRole('menuitem', { name: '编辑连接' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: '在蘑菇云中管理' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: '管理蘑菇云' })).toBeVisible()
  await expect(page.getByRole('dialog').getByText('留空则保留当前密钥（••••7890）')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: '高级设置' }).click()
  await expect(page.getByRole('dialog').getByRole('combobox')).toHaveCount(0)
  await expect(page.getByRole('dialog').getByText('legacy-name')).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()

  // A provider's own form offers only its API and compatible relays.
  await page.getByRole('button', { name: '添加连接' }).click()
  await expect(page.getByRole('dialog').getByRole('radiogroup', { name: '渠道' }).getByRole('radio')).toHaveText([/^官方/, /^其他中转/])
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()

  await page.getByRole('tab', { name: /^蘑菇云/ }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '添加蘑菇云密钥' }).click()
  await page.screenshot({ path: `${shots}/admin-mogu-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('admin: language connection restrictions can be selected and cleared without changing platform defaults', async ({ page }) => {
  await signIn(page)
  let savedChannel: ReturnType<typeof channel> | undefined
  const changes: Record<string, unknown>[] = []
  const defaultChanges: string[] = []
  const overview = () => ({ encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 }, items: [
    { provider: 'llm', revision: 0, source: 'env', config, routes: [], channels: savedChannel ? [savedChannel] : [] },
  ] })
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [
    { provider: 'llm', capability: 'llm', modelId: 'gpt-5.5', label: 'GPT 5.5', origin: 'builtin' },
  ] } }))
  await page.route('**/api/admin/system-settings/llm', route => {
    defaultChanges.push(route.request().method())
    return route.fulfill({ json: overview() })
  })
  const save = (input: Record<string, unknown>) => {
    changes.push(input)
    savedChannel = channel('language-key', 'llm', '语言连接', undefined, input)
  }
  await page.route('**/api/admin/system-settings/llm/channels', route => {
    save(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: overview() })
  })
  await page.route('**/api/admin/system-settings/channels/language-key', route => {
    save(route.request().postDataJSON())
    return route.fulfill({ json: overview() })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /大语言模型/ }).click()
  await expect(page.getByRole('heading', { name: '平台默认模型', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '添加连接', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('名称', { exact: true }).fill('语言连接')
  await dialog.getByLabel('API 密钥', { exact: true }).fill('language-key-12345678')
  await dialog.getByLabel('接口地址', { exact: true }).fill('https://llm.example.test/v1')
  const restriction = dialog.getByRole('combobox', { name: '限制此连接可调用的模型' })
  await expect(restriction).toHaveText('不额外限制')
  await expect(restriction).toHaveAccessibleDescription(/不改变平台默认模型/)
  await restriction.click()
  await page.getByRole('option', { name: /GPT 5.5/ }).click()
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(changes[0]).toMatchObject({ models: ['gpt-5.5'] })

  await page.getByRole('button', { name: '「语言连接」的更多操作' }).click()
  await page.getByRole('menuitem', { name: '编辑连接' }).click()
  await restriction.click()
  await page.getByRole('option', { name: '不额外限制', exact: true }).click()
  await expect(restriction).toHaveText('不额外限制')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await restriction.evaluate(element => {
    const style = getComputedStyle(element)
    return { height: style.height, fontSize: style.fontSize, radius: style.borderRadius }
  })).toEqual({ height: '32px', fontSize: '14px', radius: '6px' })
  await page.screenshot({ path: `${shots}/admin-language-restriction-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(changes[1]).toMatchObject({ models: [] })
  expect(defaultChanges).toEqual([])
})

test('account: one 蘑菇云 key connects images, video and language, and lists as one', async ({ page }) => {
  await signIn(page, 'user')
  const personalizedUrl = 'https://mogu.example/login?invite_code=INVITER'
  await page.route('**/api/ai-upstreams/mogu/portal', route => route.fulfill({ json: { url: personalizedUrl } }))
  let input: Record<string, unknown> | undefined
  let update: Record<string, unknown> | undefined
  const member = (id: string, capability: string, provider: string, providerConfig: Record<string, unknown>) => ({
    id, capability, provider, label: input?.label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••7890', bundleId: 'b1',
    weight: 100, health: healthy, createdAt: now, updatedAt: now, providerConfig: { provider, capability, ...providerConfig },
  })
  const items = () => input ? [
    member('b-image', 'image', 'volcengine', { upstream: 'mogu', allowedModels: [], modelAliases: {} }),
    member('b-gpt', 'image', 'openai', { upstream: 'mogu', allowedModels: [], modelAliases: {} }),
    member('b-video', 'video', 'volcengine', { upstream: 'mogu', allowedModels: [], modelAliases: {} }),
    member('b-llm', 'llm', 'openai_compatible', { upstream: 'mogu', baseUrl: 'https://751855.wengaocloud.com/v1', mainModel: 'claude-sonnet-5', chatModel: 'deepseek-flash', supportsStructuredOutputs: true }),
    { id: 'official', capability: 'video', provider: 'volcengine', label: '火山官方', state: 'active', verificationStatus: 'verified', keyPreview: '••••1234', weight: 100, health: healthy, createdAt: now, updatedAt: now,
      providerConfig: { provider: 'volcengine', capability: 'video', upstream: 'volcengine', allowedModels: [], modelAliases: {} } },
  ] : []
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: {
    platform, items: items(), settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: input ? 'user' : 'system', revision: 0 })),
  } }))
  await page.route('**/api/account/ai-credentials/bundles', route => { input = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { items: items().slice(0, 4) } }) })
  await page.route('**/api/account/ai-credentials/bundles/b1', route => { update = route.request().postDataJSON(); return route.fulfill({ json: { items: items().slice(0, 4) } }) })
  const registered = await reviewBindings(page, 'account')
  // A long list, as 蘑菇云 really returns: it must scroll inside the dialog.
  const manyModels = [...relayModels, ...Array.from({ length: 40 }, (_, index) => `relay-model-${index}`)]
  await page.route('**/api/account/ai-credentials/bundles/models', route => route.fulfill({ json: { models: manyModels } }))
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).first().click()
  const picker = page.getByRole('dialog')
  // The first choice: one key for everything; any other provider is chosen by use below it.
  await expect(picker.getByRole('button', { name: /^蘑菇云 推荐/ })).toBeVisible()
  await expect(picker.getByText('或按用途连接其他服务商')).toBeVisible()
  await page.screenshot({ path: `${shots}/byok-entry.png` })
  await picker.getByRole('button', { name: /^蘑菇云 推荐/ }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '接入蘑菇云' })).toBeVisible()
  await expect(dialog.getByRole('link', { name: '前往获取 API 密钥' })).toHaveAttribute('href', personalizedUrl)
  // Connections never choose defaults. Their optional model restriction uses canonical ids.
  await expect(dialog.getByRole('combobox', { name: '画布与制片工作台' })).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: '剧本工作台' })).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: '配置默认模型' })).toHaveAttribute('href', '/account/agent')
  await dialog.getByLabel('API 密钥', { exact: true }).fill('mogu-user-key-1234567890')
  await dialog.getByRole('button', { name: '高级设置' }).click()
  const restriction = dialog.getByRole('combobox', { name: '限制此连接可调用的模型' })
  await expect(restriction).toHaveText('不额外限制')
  await expect(restriction).toHaveAccessibleDescription(/不改变账户默认模型/)
  await restriction.click()
  const options = page.getByRole('listbox')
  await expect(options.getByRole('option', { name: /DeepSeek V4.1 Flash/ })).toBeVisible()
  await expect(options.getByRole('option', { name: 'deepseek-v4.1-flash', exact: true })).toHaveCount(0)
  await expect(options.getByRole('option', { name: 'relay-model-39' })).toHaveCount(0)
  await options.getByRole('option', { name: /DeepSeek V4.1 Flash/ }).click()
  await page.keyboard.press('Escape')
  await expect(restriction).toHaveText('DeepSeek V4.1 Flash')
  await restriction.click()
  await page.getByRole('option', { name: '不额外限制', exact: true }).click()
  await expect(restriction).toHaveText('不额外限制')
  await page.screenshot({ path: `${shots}/byok-mogu.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(input).toEqual({ upstream: 'mogu', uses: ['image', 'video', 'llm'], label: '蘑菇云', activate: true, apiKey: 'mogu-user-key-1234567890', llm: { allowedModels: [] } })
  expect([...registered]).toEqual([['b-video', { upstream: 'mogu', config: {} }]])

  // Its connections show as one, with the uses it opened.
  const card = page.locator('article').filter({ hasText: '蘑菇云 · ••••7890' })
  await expect(card).toHaveCount(1)
  await expect(card.getByText('图片生成', { exact: true })).toBeVisible()
  await expect(card.getByText('大语言模型', { exact: true })).toBeVisible()
  await expect(card.getByText('真人备案')).toBeVisible()
  await expect(card.getByText('可用', { exact: true })).toBeVisible()
  await expect(page.locator('article').filter({ hasText: '火山官方' }).getByText('Volcengine · 官方 · 视频生成 · ••••1234')).toBeVisible()
  await page.screenshot({ path: `${shots}/byok-list.png`, fullPage: true })

  // Managing keeps the saved key; dropping a use sends just that.
  await card.getByRole('button', { name: '管理连接', exact: true }).click()
  const manage = page.getByRole('dialog')
  await expect(manage.getByRole('heading', { name: '管理蘑菇云' })).toBeVisible()
  await expect(manage.getByRole('combobox', { name: '剧本工作台' })).toHaveCount(0)
  await expect(manage.getByRole('combobox', { name: '画布与制片工作台' })).toHaveCount(0)
  await manage.getByRole('checkbox', { name: /^视频生成/ }).click()
  await manage.getByRole('button', { name: '保存连接' }).click()
  await expect(manage).toHaveCount(0)
  expect(update).toEqual({ uses: ['image', 'llm'] })
})

test('account: real-person registration can be left off for a 蘑菇云 key, and turned on later from its card', async ({ page }) => {
  await signIn(page)
  let input: Record<string, unknown> | undefined
  const items = () => input ? [
    { id: 'b-video', capability: 'video', provider: 'volcengine', label: '蘑菇云', state: 'active', verificationStatus: 'unverified', keyPreview: '••••7890', bundleId: 'b1', weight: 100, health: healthy, createdAt: now, updatedAt: now,
      providerConfig: { provider: 'volcengine', capability: 'video', upstream: 'mogu', allowedModels: [], modelAliases: {} } },
  ] : []
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: {
    platform, items: items(), settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: input ? 'user' : 'system', revision: 0 })),
  } }))
  await page.route('**/api/account/ai-credentials/bundles', route => { input = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { items: items() } }) })
  const registered = await reviewBindings(page, 'account')
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: /^蘑菇云 推荐/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('API 密钥', { exact: true }).fill('mogu-user-key-1234567890')
  await dialog.getByRole('checkbox', { name: /^图片生成/ }).click()
  await dialog.getByRole('checkbox', { name: /^大语言模型/ }).click()
  await dialog.getByRole('button', { name: '高级设置' }).click()
  const realPerson = dialog.getByRole('switch', { name: /真人素材备案/ })
  await expect(realPerson).toBeChecked()
  await realPerson.click()
  await page.screenshot({ path: `${shots}/byok-mogu-real-person-off.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(registered.size).toBe(0)

  const card = page.locator('article').filter({ hasText: '蘑菇云 · ••••7890' })
  await expect(card.getByText('未设置', { exact: true })).toBeVisible()
  await card.getByRole('button', { name: '开启', exact: true }).click()
  await expect(card.getByText('可用', { exact: true })).toBeVisible()
  expect([...registered]).toEqual([['b-video', { upstream: 'mogu', config: {} }]])
  await page.screenshot({ path: `${shots}/byok-mogu-real-person-on.png`, fullPage: true })
})
