/** The Mina assistant in a browser, against mocked endpoints: no model, no database. */
import { test, expect, type Page } from '@playwright/test'

const stamp = '2026-12-05T08:00:00.000Z'
const shots = process.env.HELP_SHOTS_DIR
const section = { sectionId: 'hs_1', articleKey: 'ai-services', title: 'AI 服务', headingPath: ['添加自己的密钥'] }
const conversation = { id: 'help_conv_1', title: '怎么添加自己的密钥？', createdAt: stamp, updatedAt: stamp }
const question = { id: 'help_msg_1', conversationId: conversation.id, role: 'user', parts: [{ type: 'text', text: '怎么添加自己的密钥？' }], status: 'complete', createdAt: stamp }
const answer = {
  id: 'help_msg_2', conversationId: conversation.id, role: 'assistant', status: 'complete', mode: 'agent', model: 'test-model', retrieval: { mode: 'lexical', reason: 'platform_off' }, createdAt: stamp,
  parts: [{ type: 'text', text: '打开「设置 → AI 服务」添加密钥。' }, { type: 'source', section }, { type: 'go', destination: 'account.ai_credentials' }],
}

async function signIn(page: Page, role: 'admin' | 'user' = 'user') {
  const user = { id: 'user-1', username: role === 'admin' ? 'admin' : 'member', displayName: '林一', email: 'member@example.test', createdAt: stamp, updatedAt: stamp, role }
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(auth => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: {
    byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, marketEnabled: true, communityVisible: false, revision: 0, source: 'env', growthEnabled: true,
  } } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function mockHelp(page: Page, answering: object = { mode: 'agent', source: 'user' }) {
  const sent: unknown[] = []
  const areas: string[] = []
  let saved = false
  await page.route('**/api/help/bootstrap?*', route => {
    areas.push(new URL(route.request().url()).searchParams.get('area') ?? '')
    return route.fulfill({ json: { suggestions: ['怎么添加自己的密钥？'], answering, published: true } })
  })
  await page.route('**/api/help/conversations', route => route.fulfill({ json: { items: saved ? [conversation] : [] } }))
  await page.route('**/api/help/conversations/help_conv_1', route => route.fulfill({ json: { conversation, messages: saved ? [question, answer] : [question], compactions: [] } }))
  await page.route('**/api/help/articles/ai-services?*', route => route.fulfill({ json: { item: {
    key: 'ai-services', locale: 'zh-Hans', title: 'AI 服务：平台 AI 与自己的密钥', summary: '', areas: [], body: '# 添加自己的密钥\n打开「设置 → AI 服务」，添加服务商连接并填写密钥。',
  } } }))
  await page.route('**/api/help/messages', async route => {
    sent.push(route.request().postDataJSON())
    saved = true
    const events = [
      { type: 'conversation', conversation },
      { type: 'message', message: question },
      { type: 'message', message: { ...answer, parts: [], status: 'streaming' } },
      { type: 'activity', messageId: answer.id, activity: { tool: 'search_help', query: '添加 密钥', mode: 'lexical', sectionIds: ['hs_1'] } },
      { type: 'delta', messageId: answer.id, text: '打开「设置 → AI 服务」添加密钥。[[source:hs_1]] [[go:account.ai_credentials]]' },
      { type: 'done', message: answer },
    ]
    await route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body: events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') })
  })
  return { sent, areas }
}

const launcher = (page: Page) => page.getByRole('button', { name: 'Mina 助手' })
const card = (page: Page) => page.getByRole('dialog', { name: 'Mina 助手' })

test('pointing opens the card; a suggestion is answered with sources and a way to the page', async ({ page }) => {
  await signIn(page)
  const help = await mockHelp(page)
  await page.goto('/account/settings')
  await expect(launcher(page)).toBeVisible()
  const box = (await launcher(page).boundingBox())!
  expect(box.x).toBeLessThan(4)

  await launcher(page).hover()
  await expect(card(page)).toBeVisible()
  expect(help.areas).toContain('account.settings')
  await card(page).getByRole('button', { name: '怎么添加自己的密钥？' }).click()

  await expect(card(page).getByText('打开「设置 → AI 服务」添加密钥。')).toBeVisible()
  await expect(card(page).getByText('[[source')).toHaveCount(0)
  expect(help.sent[0]).toMatchObject({ parts: [{ type: 'text', text: '怎么添加自己的密钥？' }], context: { area: 'account.settings', locale: 'zh-Hans' } })
  await expect(card(page).getByText('关键词检索')).toBeVisible()
  if (shots) await page.screenshot({ path: `${shots}/help-answer.png` })

  // Engaged: leaving the card no longer closes it.
  await page.mouse.move(1000, 500)
  await page.waitForTimeout(700)
  await expect(card(page)).toBeVisible()

  // A source opens the whole article.
  await card(page).getByRole('button', { name: 'AI 服务 › 添加自己的密钥' }).click()
  await expect(page.getByRole('heading', { name: 'AI 服务：平台 AI 与自己的密钥' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'AI 服务：平台 AI 与自己的密钥' })).toHaveCount(0)

  // A destination navigates only when clicked.
  await card(page).getByRole('button', { name: '打开 AI 服务' }).click()
  await expect(page).toHaveURL(/\/account\/ai-credentials$/)
})

test('pointing away from a card nobody used closes it', async ({ page }) => {
  await signIn(page)
  await mockHelp(page)
  await page.goto('/account/settings')
  await launcher(page).hover()
  await expect(card(page)).toBeVisible()
  await page.mouse.move(1000, 500)
  await expect(card(page)).toHaveCount(0)
})

test('the tab is dragged to the other side and stays there; hidden, it comes back with Shift+?', async ({ page }) => {
  await signIn(page)
  await mockHelp(page)
  await page.goto('/account/settings')
  const box = (await launcher(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(900, 300, { steps: 8 })
  await page.mouse.move(1400, 300, { steps: 8 })
  await page.mouse.up()
  await page.reload()
  const moved = (await launcher(page).boundingBox())!
  expect(moved.x + moved.width).toBeGreaterThan(1436)
  expect(Math.abs(moved.y + moved.height / 2 - 300)).toBeLessThan(4)

  await launcher(page).click({ button: 'right' })
  await expect(launcher(page)).toHaveCount(0)
  await expect(page.getByText('按 Shift + ? 可以找回')).toBeVisible()
  await page.reload()
  await expect(launcher(page)).toHaveCount(0)
  await page.locator('body').click()
  await page.keyboard.press('Shift+?')
  await expect(card(page)).toBeVisible()
  await expect(launcher(page)).toBeVisible()
})

test('without a model the card says so and offers the page that fixes it', async ({ page }) => {
  await signIn(page)
  await mockHelp(page, { mode: 'search', unavailable: { code: 'AI_CREDENTIAL_MISSING', message: '还没有可用的 AI 服务。' } })
  await page.goto('/account/settings')
  await launcher(page).click()
  await expect(card(page).getByText('还没有可用的 AI 服务。')).toBeVisible()
  await expect(card(page).getByRole('button', { name: '打开 AI 服务' })).toBeVisible()
})

test('administrators find the help pages in their groups', async ({ page }) => {
  await signIn(page, 'admin')
  await page.route('**/api/admin/help/articles', route => route.fulfill({ json: { items: [{
    id: 'help_article_1', key: 'ai-services', archived: false, unpublishedLocales: ['zh-Hans'], createdAt: stamp,
    revisions: [{ id: 'r1', articleId: 'help_article_1', locale: 'zh-Hans', version: 1, title: 'AI 服务', summary: '', body: '# 添加密钥\n正文', areas: ['account.ai_credentials'], createdAt: stamp }],
  }] } }))
  await page.goto('/admin/help-articles')
  await expect(page.getByRole('textbox', { name: '标题' })).toHaveValue('AI 服务')
  await expect(page.getByRole('button', { name: 'AI 服务', pressed: true })).toBeVisible()
  const rail = page.getByRole('navigation', { name: '管理后台' })
  await expect(rail.getByRole('link', { name: '帮助文章' })).toHaveAttribute('aria-current', 'page')
  await rail.getByRole('button', { name: 'AI 与模型' }).click()
  await expect(rail.getByRole('link', { name: 'Mina 助手设置' })).toBeVisible()
  if (shots) await page.screenshot({ path: `${shots}/help-admin-articles.png` })
})
