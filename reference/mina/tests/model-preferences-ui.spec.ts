import { expect, test, type Page } from '@playwright/test'
import { modelPreferences } from './model-preferences.fixture'

const now = '2026-10-15T00:00:00.000Z'
async function setup(page: Page) {
  const user = { id: 'u', username: 'mina', displayName: 'Mina', email: 'a@example.test', createdAt: now, updatedAt: now, role: 'user' }
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(auth => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/tasks/models*', route => route.fulfill({ json: { items: [] } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('account defaults preserve unavailable selections and save only the role the user changes, by official id', async ({ page }) => {
  await setup(page)
  const preferences = modelPreferences()
  preferences.item.assistant = 'retired-model'
  preferences.effective.assistant = { model: 'retired-model', source: 'account', available: false }
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/language-models/preferences*', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      writes.push(body)
      Object.assign(preferences.item, body.values)
      for (const role of Object.keys(body.values) as (keyof typeof preferences.item)[]) preferences.effective[role] = {
        model: body.values[role] ?? preferences.inherited[role].model, source: body.values[role] ? 'account' : 'platform', available: true,
      }
    }
    return route.fulfill({ json: preferences })
  })
  await page.goto('/account/agent')
  const assistant = page.getByRole('combobox', { name: 'AI 助理模型', exact: true })
  await expect(assistant).toHaveText(/retired-model/)
  await expect(page.getByText(/当前模型 retired-model 暂不可用/)).toBeVisible()
  // Loading a broken saved selection must not trigger any writes.
  await page.waitForTimeout(900)
  expect(writes).toEqual([])
  await assistant.click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option', { name: /retired-model/ })).toHaveAttribute('aria-disabled', 'true')
  await expect(list).not.toContainText('deepseek-v4.1-flash')
  await expect(list.getByRole('option', { name: /Claude Sonnet/ })).toContainText('蘑菇云 · 官方连接')
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('claude-sonnet-5-5')
  await list.getByRole('option', { name: /Claude Sonnet/ }).click()
  await expect.poll(() => writes).toEqual([{ values: { assistant: 'claude-sonnet-5-5' } }])
  await expect(assistant).toHaveText(/Claude Sonnet/)
  await page.screenshot({ path: 'temp/model-preferences/account-desktop.png', fullPage: true })
  const style = await assistant.evaluate(element => {
    const s = getComputedStyle(element)
    return { height: s.height, fontSize: s.fontSize, radius: s.borderRadius }
  })
  expect(style).toEqual({ height: '32px', fontSize: '14px', radius: '6px' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'temp/model-preferences/account-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('recommended defaults are an explicit account action and respect the assistant vision requirement', async ({ page }) => {
  await setup(page)
  const preferences = modelPreferences()
  const writes: unknown[] = []
  await page.route('**/api/language-models/preferences*', route => {
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON())
    return route.fulfill({ json: preferences })
  })
  await page.goto('/account/agent')
  await page.getByRole('button', { name: '使用推荐配置' }).click()
  await expect.poll(() => writes).toEqual([{ values: {
    assistant: 'gemini-3.7-flash', script: 'claude-sonnet-5-5', fast: 'deepseek-flash', review: 'claude-sonnet-5-5',
  } }])
})

test('account BYOK defaults accept a custom model id and can return to the administrator default', async ({ page }) => {
  await setup(page)
  const preferences = modelPreferences()
  const writes: unknown[] = []
  await page.route('**/api/language-models/preferences*', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      writes.push(body)
      preferences.item.assistant = body.values.assistant
      preferences.items = preferences.items.filter(item => item.id !== 'My-Private-Model')
      if (body.values.assistant) preferences.items.push({ id: body.values.assistant, connections: [{ id: 'official', label: '官方连接' }] })
      preferences.effective.assistant = body.values.assistant
        ? { model: body.values.assistant, source: 'account', available: true } : preferences.inherited.assistant
    }
    return route.fulfill({ json: preferences })
  })
  await page.goto('/account/agent')
  const assistant = page.getByRole('combobox', { name: 'AI 助理模型', exact: true })
  await assistant.click()
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('My-Private-Model')
  await expect(page.getByText('找不到模型？输入完整模型 ID，即可使用自定义模型。请确认连接支持该模型。')).toBeVisible()
  await page.screenshot({ path: 'temp/model-preferences/custom-model-desktop.png', fullPage: true })
  await page.getByRole('option', { name: '使用自定义模型 ID “My-Private-Model”' }).click()
  await expect.poll(() => writes).toEqual([{ values: { assistant: 'My-Private-Model' } }])
  await expect(assistant).toHaveText('My-Private-Model')
  await page.reload()
  await expect(assistant).toHaveText('My-Private-Model')
  await page.setViewportSize({ width: 390, height: 844 })
  await assistant.click()
  const saved = page.getByRole('option', { name: /My-Private-Model/ })
  await expect(saved).not.toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('Another-Model')
  await page.screenshot({ path: 'temp/model-preferences/custom-model-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('combobox', { name: '搜索名称或输入模型 ID' }).fill('')
  await page.getByRole('option', { name: '平台默认 · Gemini 3.7 Flash' }).click()
  await expect.poll(() => writes).toHaveLength(2)
  expect(writes[1]).toEqual({ values: { assistant: null } })
})

test('platform AI defaults do not allow custom ids', async ({ page }) => {
  await setup(page)
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences('system') }))
  await page.goto('/account/agent')
  await page.getByRole('combobox', { name: 'AI 助理模型', exact: true }).click()
  await page.getByRole('combobox', { name: '搜索模型' }).fill('Not-Offered')
  await expect(page.getByRole('option', { name: /使用自定义/ })).toHaveCount(0)
})

test('the speech model is a role of its own; video and speech models can be tested before they are relied on', async ({ page }) => {
  await setup(page)
  const preferences = modelPreferences()
  preferences.item.video = 'gemini-3.7-flash'
  preferences.effective.video = { model: 'gemini-3.7-flash', source: 'account', available: true }
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: preferences }))
  const probes: unknown[] = []
  await page.route('**/api/language-models/probe', async route => {
    const body = route.request().postDataJSON() as { kind: string }
    probes.push(body)
    // A relay that took the clip and never showed it to the model.
    await route.fulfill({ json: body.kind === 'video' ? { result: 'dropped', routes: [{ result: 'dropped' }] } : { result: 'supported', routes: [{ result: 'supported' }] } })
  })
  await page.goto('/account/agent')
  // Without a speech model the words come from subtitles, which the empty choice says.
  await expect(page.getByRole('combobox', { name: '语音识别模型', exact: true })).toHaveText(/不识别（读画面字幕）/)
  await page.getByRole('button', { name: '检测' }).first().click()
  await expect.poll(() => probes).toEqual([{ model: 'gemini-3.7-flash', kind: 'video' }])
  await expect(page.getByTestId('model-probe-video')).toHaveText('上游收下了，但没交给模型')
})
