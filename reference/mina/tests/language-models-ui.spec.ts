import { modelPreferences } from './model-preferences.fixture'
import { expect, test, type Page } from '@playwright/test'

import { languageModelCatalog } from './language-model-catalog.fixture'

/**
 * The language-model catalogue (docs/design/language-models): administrators keep the platform's
 * models by official name — what each is for, a reference price, whether it reads images, which to
 * recommend, and what a relay calls it — and every model picker lists them that way.
 */
const now = '2026-10-12T08:00:00.000Z'
const shots = 'temp/language-models'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const config = { mainModel: 'deepseek-flash', chatModel: '', fastModel: '', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }

type Entry = ReturnType<typeof languageModelCatalog>[number] & Record<string, unknown>

async function signIn(page: Page) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: { encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 },
    items: ['google', 'volcengine', 'openai', 'llm'].map(provider => ({ provider, revision: 0, source: 'env', config, routes: [], channels: [] })) } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

/** The catalogue API over an in-memory list, recording what the console sends. */
async function catalogue(page: Page) {
  let items: Entry[] = languageModelCatalog(now) as Entry[]
  const sent: { method: string; path: string; body?: Record<string, unknown> }[] = []
  const list = () => ({ items })
  await page.route(url => url.pathname === '/api/language-models', route => route.fulfill({ json: { items: items.filter(item => item.enabled) } }))
  await page.route(url => url.pathname.startsWith('/api/admin/language-models'), route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/admin/language-models', '')
    const body = request.method() === 'GET' || request.method() === 'DELETE' ? undefined : request.postDataJSON() as Record<string, unknown>
    if (request.method() !== 'GET') sent.push({ method: request.method(), path, ...(body ? { body } : {}) })
    if (request.method() === 'GET') return route.fulfill({ json: list() })
    if (request.method() === 'POST') {
      const item = { relayNames: {}, defaultFor: [], enabled: true, ...body, origin: 'custom', position: 999, updatedAt: now } as Entry
      items = [...items.map(entry => ({ ...entry, defaultFor: entry.defaultFor.filter(upstream => !(item.defaultFor as string[]).includes(upstream)) })), item]
      return route.fulfill({ status: 201, json: { item } })
    }
    if (path === '/order') {
      const ids = (body!.ids as string[])
      items = [...ids.map(id => items.find(item => item.id === id)!), ...items.filter(item => !ids.includes(item.id))]
      return route.fulfill({ json: list() })
    }
    const id = decodeURIComponent(path.slice(1))
    if (request.method() === 'DELETE') { items = items.filter(item => item.id !== id); return route.fulfill({ json: { success: true } }) }
    items = items.map(item => item.id === id ? { ...item, displayName: undefined, vendor: undefined, pick: undefined, vision: undefined, price: undefined, note: undefined, ...body } as Entry : item)
    return route.fulfill({ json: { item: items.find(item => item.id === id) } })
  })
  return { sent }
}

test('administrators keep the model catalogue, and the platform’s model pickers list it', async ({ page }) => {
  await signIn(page)
  const { sent } = await catalogue(page)
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  const section = page.getByRole('region', { name: '模型目录' })
  const rows = section.getByRole('list', { name: '模型目录' }).getByRole('listitem')
  await expect(rows).toHaveCount(languageModelCatalog().length)
  await expect(rows.first()).toContainText('DeepSeek V4.1 Flash')
  await expect(rows.first()).not.toContainText('蘑菇云默认')
  await expect(rows.first()).toContainText('蘑菇云：deepseek-v4.1-flash')
  await expect(rows.nth(1)).toContainText('最省钱')
  for (const name of ['GPT-6.1 Sol', 'GPT-6.1 Luna', 'GPT-5.6 Sol', 'GPT-5.6 Luna']) {
    await expect(rows.filter({ hasText: name })).toContainText('蘑菇云不提供')
  }
  await section.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/catalogue.png`, fullPage: true })

  // A new model: its official name, what it is for, a price to compare, and 蘑菇云's name for it.
  await section.getByRole('button', { name: '添加模型' }).click()
  const dialog = page.getByRole('dialog', { name: '添加模型' })
  await dialog.getByLabel('官方名称', { exact: true }).fill('gpt-6-nova')
  await dialog.getByLabel('显示名称', { exact: true }).fill('GPT-6 Nova')
  await dialog.getByLabel('说明', { exact: true }).fill('新的万金油；问答、代码')
  await dialog.getByRole('group', { name: '推荐' }).getByRole('radio', { name: '万金油' }).click()
  await dialog.getByRole('group', { name: '看图' }).getByRole('radio', { name: '支持', exact: true }).click()
  await dialog.getByRole('group', { name: '币种' }).getByRole('radio', { name: '$' }).click()
  await dialog.getByRole('textbox', { name: '输入价' }).fill('0.2')
  await dialog.getByRole('textbox', { name: '输出价' }).fill('0.8')
  await dialog.getByRole('textbox', { name: '蘑菇云上的名称' }).fill('gpt-6-nova-premium')
  await expect(dialog.getByRole('checkbox', { name: '作为蘑菇云新连接的默认模型' })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/add-model.png` })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(sent.at(-1)).toEqual({ method: 'POST', path: '', body: {
    id: 'gpt-6-nova', displayName: 'GPT-6 Nova', note: '新的万金油；问答、代码', pick: 'allround', vision: true,
    price: { currency: 'USD', input: 0.2, output: 0.8 }, relayNames: { mogu: 'gpt-6-nova-premium' }, defaultFor: [], enabled: true, platform: false,
  } })
  await expect(rows.last()).not.toContainText('蘑菇云默认')
  await expect(rows.first()).not.toContainText('蘑菇云默认')

  // 蘑菇云 lacks a model: its traffic then skips 蘑菇云.
  await rows.filter({ hasText: 'GLM-5.3' }).getByRole('button', { name: /^编辑/ }).click()
  const edit = page.getByRole('dialog', { name: /编辑 GLM-5\.3/ })
  await expect(edit.getByLabel('官方名称', { exact: true })).toBeDisabled()
  await edit.getByRole('switch', { name: '蘑菇云提供这个模型' }).click()
  await edit.getByRole('button', { name: '保存更改' }).click()
  await expect(edit).toHaveCount(0)
  expect(sent.at(-1)).toMatchObject({ method: 'PUT', path: '/glm-5.3', body: { relayNames: { mogu: null }, vision: false, defaultFor: [] } })
  await expect(rows.filter({ hasText: 'GLM-5.3' })).toContainText('蘑菇云不提供')
  // A built-in model is disabled, never deleted.
  await rows.filter({ hasText: 'GLM-5.3' }).getByRole('button', { name: /^编辑/ }).click()
  await expect(page.getByRole('dialog', { name: /编辑 GLM-5\.3/ }).getByRole('button', { name: '删除模型' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Opened to people on the platform's AI: they can switch to it in a conversation.
  await rows.filter({ hasText: 'Kimi K3' }).getByRole('button', { name: /^编辑/ }).click()
  const kimi = page.getByRole('dialog', { name: /编辑 Kimi K3/ })
  await kimi.getByRole('switch', { name: '用平台 AI 的用户可选' }).click()
  await page.screenshot({ path: `${shots}/platform-switch.png` })
  await kimi.getByRole('button', { name: '保存更改' }).click()
  await expect(kimi).toHaveCount(0)
  expect(sent.at(-1)).toMatchObject({ method: 'PUT', path: '/kimi-k3', body: { platform: true } })
  await expect(rows.filter({ hasText: 'Kimi K3' })).toContainText('平台可选')

  await rows.filter({ hasText: 'Kimi K3' }).getByRole('button', { name: /^上移/ }).click()
  await expect.poll(() => sent.at(-1)?.path).toBe('/order')
  expect((sent.at(-1)!.body!.ids as string[]).slice(0, 4)).toEqual(['deepseek-flash', 'qwen3.8-flash', 'kimi-k3', 'gpt-6-luna'])

  await rows.filter({ hasText: 'GPT-6 Nova' }).getByRole('button', { name: /^编辑/ }).click()
  await page.getByRole('dialog', { name: /编辑 GPT-6 Nova/ }).getByRole('button', { name: '删除模型' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '删除模型' }).click()
  await expect.poll(() => sent.at(-1)).toEqual({ method: 'DELETE', path: '/gpt-6-nova' })
  await expect(rows).toHaveCount(languageModelCatalog().length)

  // The platform's own models are picked from the same catalogue, by official name.
  await page.getByRole('combobox', { name: '剧本工作台' }).click()
  await expect(page.getByRole('listbox').getByRole('option', { name: /GLM-5\.3/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: '画布与制片工作台' }).click()
  await expect(page.getByRole('listbox').getByRole('option', { name: /Kimi K3.*能力最强/ })).toBeVisible()
  await expect(page.getByRole('listbox').getByRole('option', { name: /GLM-5\.3/ })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/admin-canvas-picker.png` })
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 390, height: 844 })
  await section.getByRole('button', { name: '添加模型' }).click()
  await page.screenshot({ path: `${shots}/add-model-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('administrators configure the account defaults (including the video-understanding model) with catalogue choices, custom ids and platform inheritance', async ({ page }) => {
  await signIn(page)
  await catalogue(page)
  let settings = { ...config, accountModelDefaults: { assistant: null as string | null, script: null as string | null, fast: null as string | null, review: null as string | null } }
  let revision = 0
  const overview = () => ({ encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 },
    items: ['google', 'volcengine', 'openai', 'llm'].map(provider => ({ provider, revision, source: 'database', config: settings, routes: [], channels: [] })) })
  const writes: unknown[] = []
  await page.route(url => url.pathname === '/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/llm', route => {
    const body = route.request().postDataJSON()
    writes.push(body)
    settings = body.config
    revision++
    return route.fulfill({ json: overview() })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: '账户语言模型默认值', exact: true }) }).last()
  await expect(section.getByRole('combobox')).toHaveCount(6)
  await expect(section.getByRole('combobox', { name: '视频理解模型', exact: true })).toContainText('跟随对话模型')
  await expect(section.getByRole('combobox', { name: '语音识别模型', exact: true })).toContainText('不识别（读画面字幕）')
  await section.getByRole('combobox', { name: 'AI 助理模型', exact: true }).click()
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('gpt-6.1-sol')
  await page.getByRole('option', { name: /GPT-6\.1 Sol/ }).click()
  await section.getByRole('combobox', { name: '评审模型', exact: true }).click()
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('My-Review-Model')
  await page.getByRole('option', { name: '使用自定义模型 ID “My-Review-Model”' }).click()
  const assistant = section.getByRole('combobox', { name: 'AI 助理模型', exact: true })
  const style = await assistant.evaluate(element => {
    const computed = getComputedStyle(element)
    const icon = element.querySelector('svg')!
    return { height: computed.height, fontSize: computed.fontSize, radius: computed.borderRadius, icon: getComputedStyle(icon).width }
  })
  expect(style).toEqual({ height: '32px', fontSize: '14px', radius: '6px', icon: '16px' })
  await section.scrollIntoViewIfNeeded()
  await section.screenshot({ path: `${shots}/admin-account-defaults-desktop.png` })
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ expectedRevision: 0, config: { accountModelDefaults: { assistant: 'gpt-6.1-sol', script: null, fast: null, review: 'My-Review-Model' } } })
  await page.reload()
  await page.getByRole('tab', { name: /语言/ }).click()
  await expect(assistant).toHaveText('GPT-6.1 Sol')
  await page.setViewportSize({ width: 390, height: 844 })
  await section.scrollIntoViewIfNeeded()
  await section.screenshot({ path: `${shots}/admin-account-defaults-mobile.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await assistant.click()
  await page.getByRole('option', { name: '沿用平台默认 · DeepSeek V4.1 Flash' }).click()
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({ config: { accountModelDefaults: { assistant: null, review: 'My-Review-Model' } } })
})

test('the billing page shows where credits went model by model, by name, and narrows the ledger to one', async ({ page }) => {
  await signIn(page)
  await catalogue(page)
  const ledger = [
    { id: 'txn_chat', type: 'ai_usage', sourceType: 'ai_call', amount: -1.25, balanceAfter: 98.75, taskKind: 'ai_chat', billingMetric: 'token', provider: 'platform', model: 'deepseek-flash',
      metadata: { inputTokens: 1000, outputTokens: 250, totalTokens: 1250, inputCost: 1, outputCost: 0.25, inputUnitPrice: 0.001, outputUnitPrice: 0.001 } },
    { id: 'txn_video', type: 'task_capture', sourceType: 'task', amount: -20, balanceAfter: 80, taskKind: 'video_generation', billingMetric: 'duration_second', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
  ].map(item => ({ accountId: 'account', currency: 'credit', description: item.type, idempotencyKey: item.id, status: 'succeeded', createdAt: now, ...item }))
  const queries: URLSearchParams[] = []
  await page.route('**/api/billing/overview', route => route.fulfill({ json: { item: {
    accountId: 'account', billingStatus: 'active', creditBalance: 78.75, currency: 'credit', planName: 'Free', storage: { planName: 'Free', quotaBytes: 1, usedBytes: 0 } } } }))
  await page.route('**/api/billing/trend*', route => route.fulfill({ json: {
    range: '30d', items: [], summary: { spent: 21.25, toppedUp: 0 },
    models: [
      { taskKind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', spent: 20, count: 1 },
      { taskKind: 'ai_chat', provider: 'platform', model: 'deepseek-flash', spent: 1.25, count: 2, inputTokens: 1400, outputTokens: 300 },
    ] } }))
  await page.route(url => url.pathname === '/api/billing/transactions', route => {
    const query = new URL(route.request().url()).searchParams
    queries.push(query)
    const model = query.get('model')
    return route.fulfill({ json: { items: ledger.filter(item => !model || item.model === model) } })
  })
  await page.route(url => url.pathname.startsWith('/api/billing/transactions/'), route =>
    route.fulfill({ json: { item: { transaction: ledger.find(item => route.request().url().endsWith(item.id)) } } }))

  await page.goto('/account/billing')
  const byModel = page.getByRole('list', { name: '按模型消耗' })
  await expect(byModel.getByRole('listitem')).toHaveCount(2)
  await expect(byModel.getByRole('listitem').first()).toContainText('Seedance 2.0')
  await expect(byModel.getByRole('listitem').first()).toContainText('94.1%')
  await expect(byModel.getByRole('listitem').nth(1)).toContainText('DeepSeek V4.1 Flash')
  await expect(byModel.getByRole('listitem').nth(1)).toContainText('输入 1,400 · 输出 300 Token')
  await page.screenshot({ path: `${shots}/billing-by-model.png`, fullPage: true })

  // One row narrows the ledger to that model; the filters show it by name.
  await byModel.getByRole('button', { name: /DeepSeek V4\.1 Flash/ }).click()
  await expect.poll(() => queries.at(-1)?.get('model')).toBe('deepseek-flash')
  expect(queries.at(-1)?.get('provider')).toBe('platform')
  await expect(byModel.getByRole('button', { name: /DeepSeek V4\.1 Flash/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('combobox', { name: '模型', exact: true })).toHaveText(/DeepSeek V4\.1 Flash/)
  const table = page.getByRole('table')
  const row = table.getByRole('button').filter({ hasText: 'DeepSeek V4.1 Flash' })
  await expect(row).toContainText('输入 1,000 · 输出 250 Token')
  await expect(table.getByRole('button').filter({ hasText: 'Seedance 2.0' })).toHaveCount(0)

  // Its detail splits what input and output cost.
  await row.click()
  const detail = page.getByRole('dialog', { name: '费用明细' })
  await expect(detail).toContainText('输入费用')
  await expect(detail).toContainText('1 积分 · 1 积分/千 Token')
  await expect(detail).toContainText('0.25 积分 · 1 积分/千 Token')
  await page.screenshot({ path: `${shots}/billing-detail.png` })
  await page.keyboard.press('Escape')

  // The model filter picks from the models that spent, not a typed id.
  await page.getByRole('combobox', { name: '服务商' }).click()
  await page.getByRole('option', { name: '全部' }).click()
  await page.getByRole('combobox', { name: '模型', exact: true }).click()
  await page.getByRole('option', { name: /Seedance 2\.0/ }).click()
  await expect.poll(() => queries.at(-1)?.get('model')).toBe('doubao-seedance-2-0-260128')
  await expect(byModel.getByRole('button', { name: /DeepSeek V4\.1 Flash/ })).toHaveAttribute('aria-pressed', 'false')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/billing-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

const switcherHarness = '/src/test-harnesses/model-switcher/index.html'
const settingsFor = (source: 'system' | 'user') => ['image', 'video', 'llm'].map(capability => ({ capability, source: capability === 'llm' ? source : 'system', revision: 0 }))

/** The thread and script endpoints the switchers write to, recording each choice. */
async function switcherApi(page: Page) {
  const chosen: { thread: unknown[]; script: unknown[] } = { thread: [], script: [] }
  await page.route('**/api/chat/threads/thread_1', route => {
    const body = route.request().postDataJSON() as { model: string | null }
    chosen.thread.push(body.model)
    if (body.model === 'gpt-6-sol') return route.fulfill({ status: 422, json: { error: { code: 'LANGUAGE_MODEL_NOT_OFFERED', message: '平台暂不提供这个模型' } } })
    return route.fulfill({ json: { item: { id: 'thread_1', accountId: 'account_1', workflowId: 'workflow_1', status: 'active', createdAt: now, updatedAt: now, ...(body.model ? { model: body.model } : {}) } } })
  })
  await page.route('**/api/scripts/script_1', route => {
    const body = route.request().postDataJSON() as { llmModel: string | null }
    chosen.script.push(body.llmModel)
    return route.fulfill({ json: { item: { id: 'script_1', accountId: 'account_1', title: '雾港', locale: 'zh-Hans', batchSize: 5, status: 'drafting', createdAt: now, updatedAt: now, ...(body.llmModel ? { llmModel: body.llmModel } : {}) } } })
  })
  return chosen
}

test('on the platform’s AI a conversation switches between the offered models at their credit price, right in the composer', async ({ page }) => {
  await signIn(page)
  await catalogue(page)
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [], settings: settingsFor('system') } }))
  await page.route('**/api/language-models/platform', route => route.fulfill({ json: {
    defaults: { canvas: 'gemini-3.7-flash', script: 'deepseek-flash' },
    items: [
      { id: 'gemini-3.7-flash', displayName: 'Gemini 3.7 Flash', vision: true, price: { input: 1, output: 1 } },
      { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash', vision: false, price: { input: 0.5, output: 0.5 } },
      { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', vision: true, pick: 'strongest', price: { input: 3, output: 15 } },
      { id: 'kimi-k3', displayName: 'Kimi K3', vision: true },
    ] } }))
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences('system') }))
  const chosen = await switcherApi(page)
  await page.goto(switcherHarness)

  const conversation = page.getByRole('region', { name: 'conversation' })
  const trigger = conversation.getByRole('combobox', { name: '切换模型' })
  await expect(trigger).toHaveText(/账户默认 · Gemini 3\.7 Flash/)
  await trigger.click()
  const list = page.getByRole('listbox')
  // Priced models only, with what they cost; a text-only model is not offered on the canvas.
  await expect(list.getByRole('option', { name: /Claude Sonnet 5\.5/ })).toContainText('输入 3 · 输出 15 积分/千 Token')
  // Inheriting the account remains distinct from pinning a particular model.
  await expect(list.getByRole('option', { name: '账户默认 · Gemini 3.7 Flash', exact: true })).toBeVisible()
  await expect(list.getByRole('option', { name: /Kimi K3/ })).toHaveCount(0)
  await expect(list.getByRole('option', { name: /DeepSeek/ })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/composer-switcher-platform.png` })
  await list.getByRole('option', { name: /Claude Sonnet 5\.5/ }).click()
  await expect.poll(() => chosen.thread).toEqual(['claude-sonnet-5-5'])
  await expect(page.getByText('之后的回复改用 Claude Sonnet 5.5')).toBeVisible()
  // Every list holding the conversation learns of it, so the button shows the choice.
  await expect(page.getByTestId('thread-model')).toHaveText('claude-sonnet-5-5')
  await expect(trigger).toHaveText(/Claude Sonnet 5\.5/)

  // Back to the default.
  await trigger.click()
  await page.getByRole('listbox').getByRole('option', { name: /账户默认 · Gemini 3\.7 Flash/ }).click()
  await expect.poll(() => chosen.thread).toEqual(['claude-sonnet-5-5', null])
  await expect(page.getByTestId('thread-model')).toHaveText('')

  // The script workbench writes only: text-only models are offered there.
  const script = page.getByRole('region', { name: 'script' }).getByRole('combobox', { name: '切换模型' })
  await expect(script).toHaveText(/账户默认 · DeepSeek V4\.1 Flash/)
  await script.click()
  await page.getByRole('listbox').getByRole('option', { name: /Claude Sonnet 5\.5/ }).click()
  await expect.poll(() => chosen.script).toEqual(['claude-sonnet-5-5'])
})

test('on one’s own keys the switcher offers supported canonical models without upstream aliases or arbitrary ids', async ({ page }) => {
  await signIn(page)
  await catalogue(page)
  const connection = { id: 'relay', label: '中转', provider: 'openai_compatible', capability: 'llm', state: 'active', verificationStatus: 'verified', keyPreview: '…ab12', weight: 100,
    providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://llm.example/v1', mainModel: 'deepseek-flash', chatModel: 'gemini-3.7-flash', supportsStructuredOutputs: true },
    health: { state: 'healthy', failures: 0 }, limits: {}, detected: [], createdAt: now, updatedAt: now }
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [connection], settings: settingsFor('user') } }))
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences() }))
  const chosen = await switcherApi(page)
  await page.goto(switcherHarness)

  const trigger = page.getByRole('region', { name: 'conversation' }).getByRole('combobox', { name: '切换模型' })
  await trigger.click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option', { name: /Kimi K3/ })).toBeVisible()
  await expect(list).not.toContainText('积分')
  await page.screenshot({ path: `${shots}/composer-switcher-own.png` })
  await page.getByRole('combobox', { name: '搜索模型' }).fill('my-relay-model')
  await expect(list.getByRole('option')).toHaveCount(0)
  await page.getByRole('combobox', { name: '搜索模型' }).fill('kimi-k3')
  await list.getByRole('option', { name: /Kimi K3/ }).click()
  await expect.poll(() => chosen.thread).toEqual(['kimi-k3'])
})

test('on the platform with nothing else offered, the composer shows no switcher', async ({ page }) => {
  await signIn(page)
  await catalogue(page)
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [], settings: settingsFor('system') } }))
  await page.route('**/api/language-models/platform', route => route.fulfill({ json: {
    defaults: { canvas: 'gemini-3.7-flash', script: 'gemini-3.7-flash' }, items: [{ id: 'gemini-3.7-flash', price: { input: 1, output: 1 } }] } }))
  const preferences = modelPreferences('system')
  preferences.items = preferences.items.slice(0, 1)
  preferences.effective.script = preferences.effective.assistant
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: preferences }))
  await page.goto(switcherHarness)
  await expect(page.getByRole('region', { name: 'conversation' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '切换模型' })).toHaveCount(0)
})

for (const width of [1440, 390]) test(`administrators configure image and video account defaults at ${width}px`, async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width, height: 1000 })
  const defaults = {
    imageDefaults: { providerName: 'test', model: 'image', size: '2048x2048', params: { size: '2048x2048' } },
    videoDefaults: { providerName: 'test', model: 'video', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: false, params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' } },
  }
  let config: { imageDefaults: typeof defaults.imageDefaults | null; videoDefaults: typeof defaults.videoDefaults | null } = { imageDefaults: null, videoDefaults: null }
  let revision = 0
  const models = [
    { available: false, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2048x2048' }, displayName: 'Image Pro', fields: [{ key: 'size', label: 'Size', kind: 'select', options: [{ label: '2K', value: '2048x2048' }] }], kind: 'image_generation', model: 'image', provider: 'test' },
    { available: false, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p', durationSeconds: 5 }, displayName: 'Video Pro', fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 15, step: 1 }],
      frame: { ratioKey: 'ratio', resolutionKey: 'resolution', ratios: [{ label: '16:9', value: '16:9' }], resolutions: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }] }, kind: 'video_generation', model: 'video', provider: 'test' },
  ]
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/admin/system-settings/account-generation-defaults', route => {
    if (route.request().method() === 'PUT') {
      const input = route.request().postDataJSON()
      expect(input.expectedRevision).toBe(revision)
      sent.push(input)
      config = input.config
      revision += 1
    }
    return route.fulfill({ json: { config, revision, defaults, models } })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: '图片与视频默认值', exact: true }).click()
  const panel = page.getByRole('tabpanel', { name: '图片与视频默认值', exact: true })
  // The platform base sits above; accounts without their own choice use the account layer below it.
  await expect(panel.getByRole('heading', { name: '平台基础默认值', exact: true })).toBeVisible()
  const account = panel.locator('section').filter({ has: page.getByRole('heading', { name: '账户默认值', exact: true }) })
  const image = account.getByRole('combobox', { name: '图片模型', exact: true })
  const video = account.getByRole('combobox', { name: '视频模型', exact: true })
  await expect(image).toHaveText('沿用平台基础 · Image Pro')
  await expect(video).toHaveText('沿用平台基础 · Video Pro')
  await image.click()
  await page.getByRole('option', { name: /Image Pro.*test::image/ }).click()
  await video.click()
  await page.getByRole('option', { name: /Video Pro.*test::video/ }).click()
  await account.getByRole('button', { name: '13 秒', exact: true }).click()
  await account.getByRole('button', { name: '视频分辨率', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '1080p', exact: true }).click()
  await page.keyboard.press('Escape')
  await panel.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(config.imageDefaults?.model).toBe('image')
  expect(config.videoDefaults).toMatchObject({ defaultDurationSeconds: 13, resolution: '1080p', params: { durationSeconds: 13, resolution: '1080p' } })
  await page.reload()
  await page.getByRole('tab', { name: '图片与视频默认值', exact: true }).click()
  await expect(image).toHaveText('Image Pro')
  await expect(video).toHaveText('Video Pro')
  await expect(account.getByRole('button', { name: '视频分辨率', exact: true })).toContainText('1080p')
  const style = await image.evaluate(el => ({ height: getComputedStyle(el).height, fontSize: getComputedStyle(el).fontSize, radius: getComputedStyle(el).borderRadius, iconWidth: getComputedStyle(el.querySelector('svg')!).width }))
  expect(style).toEqual({ height: '32px', fontSize: '14px', radius: '6px', iconWidth: '16px' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/admin-generation-defaults-${width}.png`, fullPage: true })
  await image.click()
  await page.getByRole('option', { name: '沿用平台基础 · Image Pro', exact: true }).click()
  await panel.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(config.imageDefaults).toBeNull()
  expect(config.videoDefaults?.defaultDurationSeconds).toBe(13)
})
