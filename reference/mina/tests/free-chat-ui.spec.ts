import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'
import { mkdirSync } from 'node:fs'

import { modelPreferences } from './model-preferences.fixture'

const shots = 'temp/free-chat'
mkdirSync(shots, { recursive: true })
const at = (minutes: number) => new Date(Date.UTC(2026, 9, 23, 8, minutes)).toISOString()
const user = { id: 'user-lin', username: 'lin', displayName: '林一', email: 'lin@example.test', createdAt: at(0), updatedAt: at(0), role: 'user' }

const presets = [
  { id: 'p-writer', packId: 'pack-1', name: '编剧顾问', summary: '结构与人物', revision: 3, sortOrder: 0, hidden: false, updatedAt: at(0) },
  { id: 'p-critic', packId: 'pack-1', name: '毒舌评审', summary: '只挑问题，不夸', revision: 1, sortOrder: 1, hidden: false, updatedAt: at(0) },
  { id: 'p-planner', packId: 'pack-1', name: '分集策划', summary: '把故事拆成集', revision: 1, sortOrder: 2, hidden: false, updatedAt: at(0) },
]
const shortDramaPresets = [
  { id: 'p-outline', packId: 'pack-2', name: '结构顾问', summary: '检查故事结构', revision: 1, sortOrder: 0, hidden: false, updatedAt: at(0) },
  { id: 'p-dialogue', packId: 'pack-2', name: '对白编辑', summary: '让台词更有潜台词', revision: 1, sortOrder: 1, hidden: false, updatedAt: at(0) },
]
const packs = [
  { id: 'pack-1', name: '我的提示词', description: '', isDefault: true, sortOrder: 0, source: 'user', exportable: true, presets, updatedAt: at(0) },
  { id: 'pack-2', name: '短剧开发', description: '', isDefault: false, sortOrder: 1, source: 'user', exportable: true, presets: shortDramaPresets, updatedAt: at(0) },
]
const laneBase = { status: 'ready', autoCompaction: null, createdAt: at(0) }
const lanes = [
  { ...laneBase, id: 'lane-1', ordinal: 1, name: '编剧顾问', preset: { id: 'p-writer', revision: 2, name: '编剧顾问', hidden: false, outdated: true, deleted: false },
    carry: { mode: 'none' }, seed: [], references: [] },
  { ...laneBase, id: 'lane-2', ordinal: 2, name: '毒舌评审', preset: { id: 'p-critic', revision: 1, name: '毒舌评审', hidden: false, outdated: false, deleted: false },
    carry: { mode: 'recent', sourceLaneId: 'lane-1', turns: 2 }, seed: [],
    references: [{ position: 0, kind: 'transcript', sourceLaneId: 'lane-1', sourceLabel: '#1 · 编剧顾问', turnCount: 2, omittedTurns: 0, tokenEstimate: 820, sourceUserOrders: [0, 2] }] },
]
const outputs = [
  { id: 'out-1', name: '人物小传', revision: 2, charCount: 412, preview: '林默，32 岁，前刑警，因一桩旧案被迫离职……', sourceLaneId: 'lane-1', sourceMessageId: 'a1', createdAt: at(2), updatedAt: at(9) },
  { id: 'out-2', name: '分集大纲', revision: 1, charCount: 960, preview: '第 1 集：雨夜，旧案重启。第 2 集：弟弟回来了……', createdAt: at(12), updatedAt: at(12),
    origin: { outputId: 'out-8', conversationId: 'conv-2', conversationTitle: '分集节奏讨论', revision: 3, available: true } },
]
const otherOutputs = [
  { id: 'out-9', name: '城市设定', revision: 1, charCount: 1280, preview: '临江市：常年多雨的港口城市，老城区与新区隔江相望……', conversationId: 'conv-0', conversationTitle: '世界观设定', createdAt: at(1), updatedAt: at(5) },
  { id: 'out-7', name: '对白风格指南', revision: 2, charCount: 640, preview: '短句、留白、潜台词优先……', conversationId: 'conv-3', conversationTitle: '对白打磨', createdAt: at(1), updatedAt: at(3) },
]
const projects = [
  { id: 'proj-1', name: '雨夜旧案', conversationCount: 3, lastMessageAt: at(20), createdAt: at(0), updatedAt: at(20) },
  { id: 'proj-2', name: '品牌短片提案', conversationCount: 1, lastMessageAt: '2026-10-20T08:00:00.000Z', createdAt: at(0), updatedAt: at(0) },
]
const conversation = {
  id: 'conv-1', title: '短剧开发 · 雨夜旧案', projectId: 'proj-1', packId: 'pack-1', lastMessageAt: at(20), running: false, unread: false, createdAt: at(0), updatedAt: at(20),
  activeLaneId: 'lane-2', lanes, outputs, autoCompaction: null,
  accountAutoCompaction: { enabled: false, afterTurns: 20, keepRecentTurns: 6, detail: 'standard' },
}
const msg = (id: string, laneId: string, role: 'user' | 'assistant', orderIndex: number, text: string, extra: Record<string, unknown> = {}) => ({
  id, threadId: 'conv-1', accountId: 'acct', laneId, role, status: 'sent', orderIndex, parts: [{ type: 'text', text }], createdAt: at(orderIndex), updatedAt: at(orderIndex), ...extra,
})
const messages = [
  msg('u0', 'lane-1', 'user', 0, '帮我写一个反派的人物小传，悬疑短剧，雨夜旧案的背景。'),
  msg('a1', 'lane-1', 'assistant', 1, '## 林默\n\n32 岁，前刑警。十年前的雨夜，他在旧案现场做了一个选择——**放走了真凶**。\n\n- 外表：沉默、体面，总带着一把黑伞\n- 动机：赎罪，又不愿承认自己错了\n- 弱点：对雨声有生理性的恐惧'),
  msg('u2', 'lane-1', 'user', 2, '再狠一点，让观众一开始同情他。'),
  msg('a3', 'lane-1', 'assistant', 3, '可以把他放走真凶的原因改成：真凶是他唯一的弟弟。观众先看到兄弟情，再看到他为此毁掉了三个家庭。'),
  msg('u4', 'lane-2', 'user', 4, '挑一挑这个反派设定的毛病。', { parts: [{ type: 'output_ref', outputId: 'out-1', revision: 2, name: '人物小传' }, { type: 'text', text: '挑一挑这个反派设定的毛病。' }] }),
  msg('a5', 'lane-2', 'assistant', 5, '三个问题：\n\n1. **动机太顺**：弟弟这个理由观众猜得到，反转力度不够。\n2. **恐惧点廉价**：怕雨是设定，不是性格。\n3. **缺少代价**：他放走真凶之后自己失去了什么？', { versions: { count: 2, selected: 2 } }),
]

async function setup(page: Page, viewer = user) {
  const auth = { session: { id: 'session', userId: viewer.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: viewer }
  await page.addInitScript(({ auth }) => {
    if (!localStorage.getItem('mina.locale')) localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth })
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: viewer } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: {
    byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, creditsVisible: false, marketEnabled: false, revision: 0, source: 'env', growthEnabled: false,
  } } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
  await page.route(url => url.pathname === '/api/language-models/preferences', route => route.fulfill({ json: modelPreferences() }))
  await page.route(url => url.pathname === '/api/free-chat/projects', route => route.fulfill({ json: { items: projects } }))
  await page.route(url => url.pathname === '/api/free-chat/projects/proj-1', route => route.fulfill({ json: { item: projects[0] } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations' && url.searchParams.get('projectId') === 'proj-1', route => route.fulfill({ json: {
    pinned: [], items: [conversation, { ...conversation, id: 'conv-4', title: '反派动机推敲', lastMessageAt: at(8) }, { ...conversation, id: 'conv-5', title: '第一集分镜节奏', lastMessageAt: '2026-10-21T08:00:00.000Z' }],
  } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations' && !url.searchParams.get('projectId'), route => route.fulfill({ json: {
    pinned: [{ ...conversation, id: 'conv-0', title: '世界观设定', projectId: undefined, pinnedAt: at(1) }],
    items: [conversation, { ...conversation, id: 'conv-2', title: '分集节奏讨论', projectId: undefined, running: true }, { ...conversation, id: 'conv-3', title: '对白打磨', projectId: undefined, unread: true, lastMessageAt: '2026-10-21T08:00:00.000Z' }],
  } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1', route => route.fulfill({ json: { item: conversation } }))
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages', route => route.fulfill({ json: { items: messages } }))
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: packs } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/outline', route => route.fulfill({ json: {
    items: messages.filter(item => item.role === 'user').map(item => ({ messageId: item.id, laneId: item.laneId, orderIndex: item.orderIndex, preview: (item.parts.at(-1) as { text: string }).text })),
    lanes: [{ laneId: 'lane-1', messages: 4, firstOrder: 0, lastOrder: 3 }, { laneId: 'lane-2', messages: 2, firstOrder: 4, lastOrder: 5 }], truncated: false,
  } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/lanes/carry-preview', route => route.fulfill({ json: { item: {
    sources: [{ laneId: 'lane-2', label: '#2 · 毒舌评审', form: 'reference', defaultForm: 'reference', turns: 1, tokens: 260 }],
    turnTurns: 2, turnTokens: 640, referenceTurns: 1, referenceTokens: 1080, totalTokens: 1720, windowTokens: 112000,
    ...(JSON.parse(route.request().postData() ?? '{}').compress ? { compress: { inputTurns: 2, inputTokens: 1400, keptTurns: 1, summaryTokens: 200 } } : {}),
  } } }))
  const details = new Map([...presets, ...shortDramaPresets].map(preset => [preset.id, {
    ...preset, systemPrompt: '你是一位资深的短剧编剧顾问。判断标准：人物动机必须可被观众在 30 秒内理解……', lanesOnOlderRevision: preset.id === 'p-writer' ? 1 : 0,
  }]))
  await page.route(url => /^\/api\/free-chat\/presets\/[^/]+$/.test(url.pathname), async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    const current = details.get(id)!
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON()
      const saved = { ...current, ...patch, revision: current.revision + 1 }
      details.set(id, saved)
    }
    await route.fulfill({ json: { item: details.get(id) } })
  })
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/outputs/out-1', route => route.fulfill({ json: { item: { ...outputs[0], content: messages[1]!.parts[0]!.type === 'text' ? (messages[1]!.parts[0] as { text: string }).text : '' } } }))
  await page.route(url => url.pathname.endsWith('/outputs/out-1/revisions'), route => route.fulfill({ json: { items: [{ revision: 2, charCount: 412, createdAt: at(9) }, { revision: 1, charCount: 380, createdAt: at(2) }] } }))
  await page.route(url => url.pathname === '/api/free-chat/outputs', route => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? ''
    return route.fulfill({ json: { items: otherOutputs.filter(item => item.name.includes(q)) } })
  })
  await page.route(url => url.pathname === '/api/free-chat/outputs/out-9', route => route.fulfill({ json: { item: {
    ...otherOutputs[0], content: '## 临江市\n\n常年多雨的港口城市，老城区与新区隔江相望。\n\n- 老城区：骑楼、码头、旧警署\n- 新区：玻璃幕墙、填海工地',
  } } }))
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('the empty state starts a conversation with a preset', async ({ page }) => {
  await setup(page)
  await page.goto('/chat')
  await expect(page.getByRole('heading', { name: '有什么想聊的？' })).toBeVisible()
  // Free chat owns the screen: the workspace rail is replaced by a way back.
  await expect(page.getByText('快速跳转')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '返回工作区' })).toBeVisible()
  await expect(page.getByRole('complementary', { name: '对话列表' }).getByText('分集节奏讨论')).toBeVisible()
  await page.screenshot({ path: `${shots}/empty-state.png` })
  await page.getByRole('button', { name: '选择提示词', exact: true }).click()
  await page.getByRole('option', { name: /毒舌评审/ }).click()
  await expect(page.getByRole('heading', { name: '用「毒舌评审」开始' })).toBeVisible()
  await page.getByRole('button', { name: '选择项目' }).click()
  await expect(page.getByRole('option', { name: '雨夜旧案' })).toBeVisible()
  await page.screenshot({ path: `${shots}/empty-state-project.png` })
})

test('a new conversation can choose a prompt set and starts with one of its prompts', async ({ page }) => {
  await setup(page)
  let created: Record<string, unknown> | undefined
  let createAuthorization: string | undefined
  await page.route(url => url.pathname === '/api/free-chat/conversations', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON() as Record<string, unknown>
    createAuthorization = route.request().headers().authorization
    await route.fulfill({ json: { item: conversation } })
  })
  await page.goto('/chat')
  await expect(page.getByRole('button', { name: '选择提示词', exact: true })).toContainText('不使用提示词')
  await page.getByRole('button', { name: '选择提示词', exact: true }).click()
  await page.getByRole('option', { name: /对白编辑/ }).click()
  await expect(page.getByRole('heading', { name: '用「对白编辑」开始' })).toBeVisible()
  await page.getByRole('textbox', { name: '消息' }).fill('帮我修改这一段对白')
  await page.getByRole('button', { name: '发送' }).click()
  await expect.poll(() => created).toMatchObject({ packId: 'pack-2', presetId: 'p-dialogue' })
  await expect.poll(() => createAuthorization).toBe(`Bearer ${'s'.repeat(40)}`)
})

test('a conversation shows the active lane open, other lanes folded, and carried turns marked', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await expect(page.locator('article').getByText('三个问题')).toBeVisible()
  const folded = page.getByRole('button', { name: /线程 1 · 编剧顾问/ }).first()
  await expect(folded).toContainText('参考记录 2 轮')
  await expect(page.locator('article').getByText('帮我写一个反派的人物小传')).toBeHidden()
  await expect(page.getByLabel('版本', { exact: true })).toContainText('2/2')
  await page.screenshot({ path: `${shots}/conversation.png` })
  await folded.click()
  await expect(page.locator('article').getByText('帮我写一个反派的人物小传')).toBeVisible()
  await expect(page.getByRole('img', { name: '作为参考记录带入' }).first()).toBeAttached()
  await page.screenshot({ path: `${shots}/conversation-expanded.png` })
})

test('code blocks and tables in a reply follow the theme', async ({ page }) => {
  await setup(page)
  const reply = '对白节奏可以按镜头算：\n\n```ts\nconst beats = shots.map(shot => ({ id: shot.id, seconds: 4 }))\nexport default beats\n```\n\n| 镜头 | 时长 |\n| --- | --- |\n| 01 | 4 秒 |\n| 02 | 6 秒 |'
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages', route => route.fulfill({ json: {
    items: [...messages.slice(0, 5), msg('a5', 'lane-2', 'assistant', 5, reply)],
  } }))
  const line = page.locator('pre code').filter({ hasText: 'const beats' }).locator('span span').first()
  // Code is not syntax-coloured: it inherits the reading ink, so it is the foreground of each theme.
  const ink = { light: 'rgb(55, 53, 47)', dark: 'rgb(246, 245, 244)' }
  for (const theme of ['light', 'dark'] as const) {
    await page.addInitScript(theme => localStorage.setItem('mina.theme', theme), theme)
    await page.goto('/chat/conv-1')
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)
    await expect(line).toHaveCSS('color', ink[theme])
    await page.screenshot({ path: `${shots}/markdown-code-${theme}.png` })
  }
})

test('lane and model sit in the composer and the timeline opens as a floating card', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/chat/conv-1')
  const header = page.locator('main header')
  await expect(header.getByRole('button', { name: '更多', exact: true })).toBeVisible()
  expect(await header.evaluate(element => getComputedStyle(element).borderBottomWidth)).toBe('0px')
  await expect(header.getByRole('button', { name: '切换线程' })).toHaveCount(0)
  await expect(header.getByRole('combobox', { name: /切换模型/ })).toHaveCount(0)
  const composer = page.getByRole('textbox', { name: '消息', exact: true }).locator('xpath=..')
  await expect(composer.getByRole('button', { name: '切换线程' })).toBeVisible()
  await expect(composer.getByRole('combobox', { name: /切换模型/ })).toBeVisible()

  const outline = page.getByRole('region', { name: '时间线', exact: true })
  await expect(outline).toHaveCount(0)
  const toggle = header.getByRole('button', { name: '时间线', exact: true })
  await toggle.click()
  await expect(outline).toBeFocused()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const card = await outline.evaluate(element => ({ shadow: getComputedStyle(element).boxShadow, radius: getComputedStyle(element).borderRadius, height: element.getBoundingClientRect().height, column: element.parentElement!.parentElement!.getBoundingClientRect().height }))
  expect(card.shadow).not.toBe('none')
  expect(card.radius).toBe('6px')
  expect(card.height).toBeLessThan(card.column / 2)
  await page.screenshot({ path: `${shots}/outline-card.png` })
  await outline.getByRole('button', { name: '挑一挑这个反派设定的毛病' }).first().click()
  await expect(outline).toBeVisible()
  await header.getByRole('button', { name: /产出物/ }).click()
  await expect(outline).toHaveCount(0)
  await expect(page.getByRole('region', { name: '产出物', exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/outputs-card.png` })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('region', { name: '产出物', exact: true })).toHaveCount(0)

  await page.setViewportSize({ width: 1100, height: 800 })
  await toggle.click()
  expect(await outline.evaluate(element => getComputedStyle(element.parentElement!).position)).toBe('absolute')
  await page.keyboard.press('Escape')
  await expect(outline).toHaveCount(0)
  await expect(toggle).toBeFocused()
})

test('opening a lane picks history from several lanes with a live estimate', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: '切换线程' }).first().click()
  await expect(page.getByText('本对话的线程')).toBeVisible()
  await page.screenshot({ path: `${shots}/lane-switcher.png` })
  await page.getByRole('option', { name: /分集策划/ }).click()
  await expect(page.getByRole('dialog', { name: /新线程 · 分集策划/ })).toBeVisible()
  await page.getByRole('radio', { name: '自定义选择' }).click()
  await expect(page.getByText('按对话轮次 2 轮 · 参考记录 1 轮 · 约 1.7K tokens')).toBeVisible()
  await page.getByRole('switch', { name: /AI 整体压缩为参考摘要/ }).click()
  await expect(page.getByText(/待压缩 2 轮/)).toBeVisible()
  const focus = page.getByLabel('压缩重点')
  expect(await focus.evaluate(element => element.tagName)).toBe('TEXTAREA')
  await focus.fill('人物设定\n已否决的方案')
  await expect(focus).toHaveValue('人物设定\n已否决的方案')
  await expect(page.getByRole('status', { name: '将带入的上下文' })).toContainText('占模型上限约 2%')
  await page.screenshot({ path: `${shots}/new-lane.png` })
  await page.getByRole('radio', { name: '空白开始' }).click()
  await expect(page.getByRole('radio', { name: '空白开始' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('switch', { name: /AI 整体压缩为参考摘要/ })).toHaveCount(0)
  await expect(page.getByText('从空白历史开始。')).toBeVisible()
  await page.getByRole('radio', { name: '沿用当前线程' }).click()
  await expect(page.getByRole('status', { name: '将带入的上下文' })).toBeVisible()
  expect(await page.getByRole('radio', { name: '空白开始' }).evaluate(element => getComputedStyle(element).borderTopColor))
    .toBe(await page.getByRole('radio', { name: '最近几轮' }).evaluate(element => getComputedStyle(element).borderTopColor))
  await page.screenshot({ path: `${shots}/new-lane-inherit.png` })
})

test('a new lane can search and use a prompt from any set without changing the conversation set', async ({ page }) => {
  await setup(page)
  let created: Record<string, unknown> | undefined
  let changedPack = false
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/lanes', async route => {
    created = route.request().postDataJSON()
    await route.fulfill({ json: { item: { ...lanes[1], id: 'lane-3', ordinal: 3, name: '编剧顾问' } } })
  })
  page.on('request', request => {
    if (request.method() === 'PATCH' && request.url().endsWith('/conversations/conv-1') && request.postDataJSON()?.packId) changedPack = true
  })
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: '切换线程' }).first().click()
  await expect(page.getByRole('group', { name: '短剧开发', exact: true }).getByRole('option', { name: /对白编辑/ })).toBeVisible()
  await page.getByRole('option', { name: /对白编辑/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: '提示词', exact: true }).click()
  await page.getByPlaceholder('搜索提示词').fill('我的提示词 编剧顾问')
  await page.getByRole('option', { name: /编剧顾问/ }).click()
  await expect(dialog.getByRole('combobox', { name: '提示词', exact: true })).toContainText('编剧顾问')
  await expect(dialog.getByRole('combobox', { name: '提示词', exact: true })).toContainText('我的提示词')
  const presetBox = await dialog.getByRole('combobox', { name: '提示词', exact: true }).boundingBox()
  const nameBox = await dialog.getByRole('textbox', { name: '线程名称', exact: true }).boundingBox()
  expect(Math.abs(presetBox!.y - nameBox!.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(presetBox!.height - nameBox!.height)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: `${shots}/new-lane-any-pack.png` })
  await dialog.getByRole('button', { name: '开始新线程' }).click()
  await expect.poll(() => created?.presetId).toBe('p-writer')
  expect(changedPack).toBe(false)
})

test('outputs open from the header and can be referenced', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: /产出物/ }).first().click()
  await expect(page.getByRole('region', { name: '产出物', exact: true }).getByText('人物小传')).toBeVisible()
  await page.screenshot({ path: `${shots}/outputs.png` })
  await page.getByRole('region', { name: '产出物', exact: true }).getByText('人物小传').click()
  await expect(page.getByRole('region', { name: '产出物', exact: true }).getByRole('button', { name: '引用', exact: true })).toBeVisible()
  await page.getByRole('region', { name: '产出物', exact: true }).getByRole('button', { name: '引用', exact: true }).click()
  await expect(page.getByRole('button', { name: '移除 人物小传' })).toBeVisible()
  await page.screenshot({ path: `${shots}/composer-reference.png` })
})

test('outputs of other conversations can be picked with @ and browsed in the sheet', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('@')
  const picker = page.getByRole('listbox', { name: '产出物' })
  await expect(picker.getByText('其他对话')).toBeVisible()
  await expect(picker.getByRole('option', { name: /城市设定.*世界观设定/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/mention-other.png` })
  await picker.getByRole('option', { name: /城市设定/ }).dispatchEvent('mousedown')
  await expect(page.getByRole('button', { name: '移除 城市设定' })).toBeVisible()
  await expect(page.getByText('· 世界观设定')).toBeVisible()
  await page.screenshot({ path: `${shots}/composer-foreign-reference.png` })

  await page.getByRole('button', { name: /产出物/ }).first().click()
  const sheet = page.getByRole('region', { name: '产出物', exact: true })
  await expect(sheet.getByText('来自「分集节奏讨论」')).toBeVisible()
  await sheet.getByRole('tab', { name: '其他对话' }).click()
  await expect(sheet.getByText('对白风格指南')).toBeVisible()
  await page.screenshot({ path: `${shots}/outputs-other.png` })
  await sheet.getByText('城市设定').click()
  await expect(sheet.getByText('来自「世界观设定」')).toBeVisible()
  await expect(sheet.getByRole('link', { name: '打开所在对话' })).toBeVisible()
  await page.screenshot({ path: `${shots}/outputs-other-detail.png` })
})

test('context settings explain auto-compression with presets and custom values', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: '更多' }).first().click()
  await page.getByRole('menuitem', { name: '上下文设置' }).click()
  await page.getByRole('switch', { name: /自动压缩/ }).click()
  await expect(page.getByText(/超过 20 轮后/)).toBeVisible()
  const preview = page.getByRole('figure', { name: '压缩效果预览' })
  await expect(preview).toContainText('前 14 轮并入摘要')
  await expect(preview).toContainText('保留原文 6 轮')
  await page.screenshot({ path: `${shots}/context-settings.png` })
  await page.getByRole('radio', { name: /仅 线程/ }).click()
  await expect(page.getByRole('dialog')).toContainText('本对话：超过 20 轮自动压缩')
  await expect(page.getByRole('switch', { name: /自动压缩/ })).toHaveCount(0)
})

test('conversations drag onto a project folder and back out to the history list', async ({ page }) => {
  await setup(page)
  const moves: Array<{ id: string; projectId: string | null }> = []
  await page.route(url => /^\/api\/free-chat\/conversations\/conv-[24]$/.test(url.pathname), async route => {
    const id = route.request().url().split('/').pop()!
    const body = route.request().postDataJSON() ?? {}
    if (route.request().method() === 'PATCH') moves.push({ id, projectId: body.projectId ?? null })
    await route.fulfill({ json: { item: { ...conversation, id, title: id === 'conv-2' ? '分集节奏讨论' : '反派动机推敲', projectId: body.projectId ?? undefined } } })
  })
  await page.goto('/chat/conv-1')
  const sidebar = page.getByRole('complementary', { name: '对话列表' })
  await sidebar.getByRole('link', { name: '分集节奏讨论' }).dragTo(sidebar.getByRole('button', { name: '品牌短片提案', exact: true }))
  await expect.poll(() => moves).toContainEqual({ id: 'conv-2', projectId: 'proj-2' })

  const data = await page.evaluateHandle(() => new DataTransfer())
  const filed = sidebar.getByRole('link', { name: '反派动机推敲' })
  await filed.dispatchEvent('dragstart', { dataTransfer: data })
  const zone = sidebar.getByRole('status').filter({ hasText: '拖到这里移出项目' })
  await expect(zone).toBeVisible()
  await page.screenshot({ path: `${shots}/drag-unfile.png` })
  await zone.dispatchEvent('dragover', { dataTransfer: data })
  await zone.dispatchEvent('drop', { dataTransfer: data })
  await expect.poll(() => moves).toContainEqual({ id: 'conv-4', projectId: null })
  await filed.dispatchEvent('dragend', { dataTransfer: data })
})

test('the prompt library edits a preset with its revision context', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/presets')
  await expect(page.getByRole('heading', { name: '提示词库' })).toBeVisible()
  await expect(page.getByText('默认分组')).toHaveCount(0)
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  await expect(page.getByText('版本 3', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '编辑提示词' }).getByRole('button', { name: '在新对话中使用', exact: true })).toBeVisible()
  await expect(page.locator('[data-preset-toolbar]').getByText('· 1 个线程在用旧版本')).toBeVisible()
  await page.getByText('版本 3', { exact: true }).hover()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByLabel('系统提示词').fill('你是一位资深的短剧编剧顾问。')
  await expect(page.getByRole('status')).toContainText('修改将自动保存')
  await expect(page.getByRole('status')).toContainText('已保存')
  await page.screenshot({ path: `${shots}/preset-library.png` })
})

test('creative guides seed editable fiction and screenplay prompts without replacing existing work', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/presets')
  const prompt = page.getByLabel('系统提示词')
  await prompt.fill('')
  const starters = page.getByRole('region', { name: '从创作任务开始' })
  for (const name of ['小说正文', '人物小传', '故事大纲', '剧本场景']) await expect(starters.getByRole('button', { name: new RegExp(name) })).toBeVisible()
  const starterStyles = await starters.getByRole('button', { name: '小说正文', exact: true }).evaluate(element => {
    const style = getComputedStyle(element)
    return { height: element.getBoundingClientRect().height, border: style.borderTopWidth, radius: style.borderRadius }
  })
  expect(starterStyles.height).toBeLessThanOrEqual(160)
  await expect(starters.getByRole('button', { name: '小说正文', exact: true })).toContainText(/./)
  expect(starterStyles.border).toBe('1px')
  expect(starterStyles.radius).toBe('6px')
  await expect(page.getByRole('status')).toContainText('已保存')
  await page.screenshot({ path: `${shots}/creative-starters.png` })
  await starters.getByRole('button', { name: /人物小传/ }).click()
  await expect(prompt).toHaveValue(/核心欲望、恐惧/)
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  await expect(starters).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('已保存')
  await prompt.fill('')
  await starters.getByRole('button', { name: /剧本场景/ }).click()
  await expect(prompt).toHaveValue(/可表演、可拍摄/)
  await expect(page.locator('main footer')).toHaveCount(0)
  await page.screenshot({ path: `${shots}/creative-script-prompt.png` })
})

test('preset library return saves edits before opening the last conversation', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  await page.goto('/chat/presets')
  await expect(page.getByRole('heading', { name: '提示词库' })).toBeVisible()
  await page.getByLabel('系统提示词').fill('尚未保存的修改')
  await page.getByRole('button', { name: '返回对话' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/chat\/conv-1$/)
})

test('workspace back ignores stale free chat destinations', async ({ page }) => {
  await setup(page)
  await page.goto('/chat')
  await page.evaluate(() => sessionStorage.setItem('mina.workspace.returnPath', '/chat/conv-1'))
  await page.getByRole('button', { name: '返回工作区' }).click()
  await expect(page).toHaveURL(/\/projects$/)
})

test('a lane compressing its history shows the summary card and holds the composer', async ({ page }) => {
  await setup(page)
  const preparing = { ...laneBase, id: 'lane-3', ordinal: 3, name: '分集策划', status: 'preparing', preset: { id: 'p-planner', revision: 1, name: '分集策划', hidden: false, outdated: false, deleted: false },
    carry: { mode: 'inherit', sourceLaneId: 'lane-2' }, compress: { keepRecentTurns: 2, detail: 'standard' }, seed: [], references: [], compressSource: [{ laneId: 'lane-1', fromOrder: 0, toOrder: 3 }] }
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1', route => route.fulfill({ json: { item: { ...conversation, activeLaneId: 'lane-3', lanes: [...lanes, preparing] } } }))
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages', route => route.fulfill({ json: { items: [...messages,
    msg('u6', 'lane-3', 'user', 6, '', { parts: [{ type: 'compress_request', purpose: 'lane_summary', sourceLabel: '#1 · 编剧顾问', turns: 2, detail: 'standard' }] }),
    msg('a7', 'lane-3', 'assistant', 7, '**人物**：林默，前刑警，十年前放走了真凶（他的弟弟）。\n\n**已否决**：用“怕雨”作为核心恐惧——只是设定，不是性格。', { status: 'streaming' }),
  ] } }))
  await page.goto('/chat/conv-1')
  await expect(page.getByRole('region', { name: '参考摘要' })).toContainText('压缩中')
  await expect(page.getByText('正在为这个线程压缩历史…').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '停止' }).last()).toBeVisible()
  await page.screenshot({ path: `${shots}/compressing-lane.png` })
})

test('project folders expand beside the current conversation and start chats in place', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  const rail = page.getByRole('complementary', { name: '对话列表' })
  const folder = rail.getByRole('button', { name: '雨夜旧案', exact: true })
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  await expect(rail.getByRole('link', { name: '反派动机推敲' })).toBeVisible()
  await folder.click()
  await expect(rail.getByRole('link', { name: '反派动机推敲' })).toBeHidden()
  await expect(page.locator('article').getByText('三个问题')).toBeVisible()
  await expect(page).toHaveURL(/\/chat\/conv-1$/)
  await folder.click()
  await page.screenshot({ path: `${shots}/project-folder.png` })
  await rail.getByRole('button', { name: '在「雨夜旧案」中新建对话' }).click()
  await expect(page).toHaveURL(/project=proj-1/)
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveAttribute('placeholder', '在「雨夜旧案」中开始新对话…')
  await expect(rail.getByRole('link', { name: '反派动机推敲' })).toBeVisible()
  await page.screenshot({ path: `${shots}/project-new-conversation.png` })
})

test('long conversation titles truncate instead of scrolling the list sideways', async ({ page }) => {
  await setup(page)
  const longTitle = '《万蝎围村：当初赶我走，灾临跪求我救命？》第十七集 柴房对峙与协议撕毁的完整改写稿'
  await page.route(url => url.pathname === '/api/free-chat/conversations' && url.searchParams.get('projectId') === 'proj-1', route => route.fulfill({ json: {
    pinned: [], items: [conversation, { ...conversation, id: 'conv-4', title: longTitle, lastMessageAt: at(8) }],
  } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations' && !url.searchParams.get('projectId'), route => route.fulfill({ json: {
    pinned: [], items: [{ ...conversation, id: 'conv-2', title: `${longTitle}（未归类）`, projectId: undefined }],
  } }))
  await page.goto('/chat/conv-1')
  const rail = page.getByRole('complementary', { name: '对话列表' })
  const list = rail.getByRole('navigation', { name: '对话列表' })
  await expect(list.getByRole('link', { name: longTitle, exact: true })).toBeVisible()
  await expect(list.getByRole('link', { name: `${longTitle}（未归类）` })).toBeVisible()
  // Nothing in the list is wider than the list, so it never scrolls sideways.
  expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  for (const name of [longTitle, `${longTitle}（未归类）`]) {
    const box = await list.getByRole('link', { name, exact: true }).boundingBox()
    const railBox = await rail.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(railBox!.x + railBox!.width)
  }
  await page.screenshot({ path: `${shots}/long-titles.png` })
})

test('on a phone the list moves into a drawer', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/chat/conv-1')
  await expect(page.locator('article').getByText('三个问题')).toBeVisible()
  await page.screenshot({ path: `${shots}/phone.png` })
  await page.getByRole('button', { name: '对话列表' }).first().click()
  await expect(page.getByRole('dialog').getByText('分集节奏讨论')).toBeVisible()
  await page.screenshot({ path: `${shots}/phone-drawer.png` })
})

test('autosave coalesces typing and preserves new input during slow saves', async ({ page }) => {
  await setup(page)
  const writes: string[] = []
  await page.route(url => url.pathname === '/api/free-chat/presets/p-writer', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const patch = route.request().postDataJSON()
    writes.push(patch.systemPrompt)
    if (writes.length === 1) await new Promise(resolve => setTimeout(resolve, 900))
    await route.fulfill({ json: { item: { ...presets[0], ...patch, revision: 3 + writes.length, lanesOnOlderRevision: 1 } } })
  })
  await page.goto('/chat/presets')
  const input = page.getByLabel('系统提示词')
  await input.fill('first')
  await expect.poll(() => writes.length).toBe(1)
  await input.fill('second'); await input.fill('latest')
  await expect(page.getByRole('status')).toContainText('已保存')
  expect(writes).toEqual(['first', 'latest'])
  await expect(input).toHaveValue('latest')
  await input.fill('saved before switching')
  await page.getByRole('button', { name: '毒舌评审', exact: true }).click()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('毒舌评审')
  expect(writes.at(-1)).toBe('saved before switching')
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
})

test('failed autosave keeps input and blocks switching until retry succeeds', async ({ page }) => {
  await setup(page)
  let offline = true
  await page.route(url => url.pathname === '/api/free-chat/presets/p-writer', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    if (offline) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Offline' } } })
    await route.fallback()
  })
  await page.goto('/chat/presets')
  await page.getByLabel('系统提示词').fill('这段编辑不能丢失')
  await expect(page.getByRole('status')).toContainText('保存失败，编辑内容已保留')
  await page.getByRole('button', { name: '毒舌评审', exact: true }).click()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  await expect(page.getByLabel('系统提示词')).toHaveValue('这段编辑不能丢失')
  await page.screenshot({ path: `${shots}/preset-save-error.png` })
  offline = false
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('已保存')
  await page.getByRole('button', { name: '毒舌评审', exact: true }).click()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('毒舌评审')
})

test('folders fetch histories on expansion and history search debounces requests', async ({ page }) => {
  await setup(page)
  const queries: URL[] = []
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/free-chat/conversations') queries.push(url) })
  await page.goto('/chat')
  await expect(page.getByRole('heading', { name: '有什么想聊的？' })).toBeVisible()
  expect(queries.filter(url => url.searchParams.has('projectId'))).toHaveLength(0)
  expect(queries.some(url => url.searchParams.get('unfiled') === 'true')).toBe(true)
  await page.getByRole('button', { name: '雨夜旧案', exact: true }).click()
  await expect(page.getByRole('link', { name: '反派动机推敲' })).toBeVisible()
  expect(queries.filter(url => url.searchParams.get('projectId') === 'proj-1')).toHaveLength(1)
  const search = page.getByRole('textbox', { name: '搜索对话', exact: true })
  await search.fill('分'); await search.fill('分集'); await search.fill('分集节奏')
  await expect.poll(() => queries.filter(url => url.searchParams.has('q')).length).toBe(1)
  expect(queries.at(-1)?.searchParams.get('q')).toBe('分集节奏')
})

test('built styles keep shared control geometry across languages and themes', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/presets')
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  const measured = await page.getByRole('button', { name: '新建提示词', exact: true }).evaluate(element => {
    const style = getComputedStyle(element)
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize }
  })
  expect(measured).toEqual({ height: '32px', radius: '6px', fontSize: '14px' })
  expect(await page.getByLabel('名称', { exact: true }).evaluate(element => ({ size: getComputedStyle(element).fontSize, weight: getComputedStyle(element).fontWeight }))).toEqual({ size: '20px', weight: '600' })
  expect(await page.getByRole('complementary', { name: '提示词' }).evaluate(element => element.getBoundingClientRect().width)).toBe(256)
  const toolbar = await page.locator('[data-preset-toolbar]').evaluate(element => {
    const action = element.querySelector('button')!
    const status = element.querySelector('[role="status"]')!
    const version = element.querySelector('[tabindex]')!
    const center = (node: Element) => { const rect = node.getBoundingClientRect(); return rect.y + rect.height / 2 }
    return { action: center(action), status: center(status), version: center(version), fill: getComputedStyle(action).backgroundColor, ink: getComputedStyle(element.closest('section')!).color }
  })
  expect(Math.abs(toolbar.action - toolbar.status)).toBeLessThanOrEqual(1)
  expect(Math.abs(toolbar.action - toolbar.version)).toBeLessThanOrEqual(1)
  expect(toolbar.fill).toBe(toolbar.ink)

  await expect(page.locator('main footer, main header')).toHaveCount(0)
  expect(await page.locator('#preset-system').evaluate(element => getComputedStyle(element).getPropertyValue('field-sizing'))).toBe('fixed')
  for (const locale of ['en', 'zh-Hans']) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(({ locale, theme }) => { localStorage.setItem('mina.locale', locale); localStorage.setItem('theme', theme) }, { locale, theme })
      await page.reload()
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      await expect(page.locator('#preset-system')).toBeVisible()
      await page.locator('#preset-system').fill('')
      await expect(page.getByRole('status')).toContainText(locale === 'en' ? 'All changes saved' : '已保存')
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
      await page.screenshot({ path: `${shots}/preset-library-${locale}-${theme}.png` })
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#preset-system')).toBeVisible()
  await page.screenshot({ path: `${shots}/preset-library-phone.png` })
  await page.getByRole('button', { name: '提示词', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: '返回对话', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('button', { name: '新建提示词集', exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/preset-library-phone-folders.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
})

test('creating a project keeps the current conversation visible', async ({ page }) => {
  await setup(page)
  await page.route(url => url.pathname === '/api/free-chat/projects', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    await route.fulfill({ json: { item: { ...projects[0], id: 'new-project', name: '新故事', conversationCount: 0 } } })
  })
  await page.route(url => url.pathname === '/api/free-chat/conversations' && url.searchParams.get('projectId') === 'new-project', route => route.fulfill({ json: { pinned: [], items: [] } }))
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: '新建项目', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '名称' }).fill('新故事')
  await dialog.getByRole('button', { name: '新建项目', exact: true }).click()
  await expect(page.getByRole('button', { name: '新故事', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(page).toHaveURL(/\/chat\/conv-1$/)
  await expect(page.locator('article').getByText('三个问题')).toBeVisible()
})

test('moving the open conversation updates both folder placement and its header', async ({ page }) => {
  await setup(page)
  let projectId: string | undefined = 'proj-1'
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1', async route => {
    if (route.request().method() === 'PATCH' && 'projectId' in route.request().postDataJSON()) projectId = route.request().postDataJSON().projectId ?? undefined
    await route.fulfill({ json: { item: { ...conversation, projectId } } })
  })
  await page.route(url => url.pathname === '/api/free-chat/conversations' && url.searchParams.get('projectId') === 'proj-2', route => route.fulfill({ json: { pinned: [], items: [{ ...conversation, projectId: 'proj-2' }] } }))
  await page.goto('/chat/conv-1')
  await page.locator('header').getByRole('button', { name: '更多', exact: true }).click()
  await page.getByRole('menuitem', { name: '移到项目', exact: true }).click()
  await page.getByRole('dialog').getByRole('option', { name: '品牌短片提案', exact: true }).click()
  await expect(page.locator('header').getByRole('link', { name: '品牌短片提案', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '品牌短片提案', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await page.locator('header').getByRole('button', { name: '更多', exact: true }).click()
  await page.getByRole('menuitem', { name: '移到项目', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('目前在「品牌短片提案」中')
  await page.screenshot({ path: `${shots}/move-dialog.png` })
  await page.getByRole('dialog').getByRole('option', { name: '移出项目', exact: true }).click()
  await expect(page.locator('header').getByRole('link', { name: '品牌短片提案', exact: true })).toHaveCount(0)
  await expect(page.getByRole('complementary', { name: '对话列表' }).getByRole('link', { name: conversation.title, exact: true })).toHaveCount(1)
})

test('browser back waits for autosave and stays in the editor after a failed save', async ({ page }) => {
  await setup(page)
  let offline = true
  await page.route(url => url.pathname === '/api/free-chat/presets/p-writer', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    if (offline) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Offline' } } })
    await route.fallback()
  })
  await page.goto('/chat')
  await page.getByRole('link', { name: '提示词库', exact: true }).click()
  await page.getByLabel('系统提示词').fill('浏览器返回也要保留这段内容')
  await expect(page.getByRole('status')).toContainText('保存失败')
  await page.evaluate(() => history.back())
  await expect(page.getByLabel('系统提示词')).toHaveValue('浏览器返回也要保留这段内容')
  await expect(page).toHaveURL(/\/chat\/presets$/)
  offline = false
  await page.evaluate(() => history.back())
  await expect(page).toHaveURL(/\/chat$/)
})

test('the library uses text rows in collapsible folders and keeps the editor when folding', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/presets')
  const rail = page.getByRole('complementary', { name: '提示词' })
  const folder = rail.getByRole('button', { name: '我的提示词', exact: true })
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  const writer = rail.getByRole('button', { name: '编剧顾问', exact: true })
  await expect(writer.locator('svg')).toHaveCount(0)
  await expect(writer).toHaveText('编剧顾问')
  await expect(rail.getByText('没有说明')).toHaveCount(0)
  await expect(rail.getByRole('button', { name: '新建提示词集', exact: true })).toHaveText('')
  await folder.click()
  await expect(writer).toBeHidden()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  await rail.getByRole('button', { name: '短剧开发', exact: true }).click()
  await rail.getByRole('button', { name: '对白编辑', exact: true }).click()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('对白编辑')
  await page.screenshot({ path: `${shots}/preset-library-folders.png` })
})

test('a new prompt set opens as a folder and creates its first prompt there', async ({ page }) => {
  await setup(page)
  const library = structuredClone(packs)
  const created = { id: 'new-prompt', packId: 'pack-3', name: '新提示词', summary: '', revision: 1, sortOrder: 0, hidden: false, updatedAt: at(0), systemPrompt: '', lanesOnOlderRevision: 0 }
  await page.route(url => url.pathname === '/api/free-chat/packs', async route => {
    if (route.request().method() === 'POST') {
      const pack = { ...packs[1]!, id: 'pack-3', name: route.request().postDataJSON().name, presets: [] }
      library.push(pack)
      return route.fulfill({ json: { item: pack } })
    }
    await route.fulfill({ json: { items: library } })
  })
  await page.route(url => url.pathname === '/api/free-chat/packs/pack-3/presets', async route => {
    library.find(pack => pack.id === 'pack-3')!.presets.push(created)
    await route.fulfill({ json: { item: created } })
  })
  await page.route(url => url.pathname === '/api/free-chat/presets/new-prompt', route => route.fulfill({ json: { item: created } }))
  await page.goto('/chat/presets')
  await page.getByRole('button', { name: '新建提示词集', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('角色设定')
  await dialog.getByRole('button', { name: '新建提示词集', exact: true }).click()
  const folder = page.getByRole('region', { name: '角色设定', exact: true })
  await expect(folder.getByRole('button', { name: '角色设定', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  await folder.getByRole('button', { name: '新建提示词', exact: true }).click()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('新提示词')
  await expect(folder.getByRole('button', { name: '新提示词', exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/preset-library-new-folder.png` })
})

test('the selected prompt chip shows its name without a monogram', async ({ page }) => {
  await setup(page)
  await page.goto('/chat?preset=p-writer')
  const picker = page.getByRole('button', { name: '选择提示词', exact: true })
  await expect(picker).toHaveText('编剧顾问')
  await expect(picker.locator('svg')).toHaveCount(1)
  await expect(picker.locator('span')).toHaveCount(1)
  await page.screenshot({ path: `${shots}/preset-name-only.png` })
})

test('moving a prompt uses a destination picker and selects it in the destination folder', async ({ page }) => {
  await setup(page)
  const library = structuredClone(packs)
  let current = { ...presets[0]!, systemPrompt: '保持人物动机清晰。', lanesOnOlderRevision: 1 }
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: library } }))
  await page.route(url => url.pathname === '/api/free-chat/presets/p-writer', async route => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON()
      current = { ...current, ...patch }
      if (patch.packId) {
        for (const pack of library) pack.presets = pack.presets.filter(preset => preset.id !== current.id)
        library.find(pack => pack.id === patch.packId)!.presets.push(current)
      }
    }
    await route.fulfill({ json: { item: current } })
  })
  await page.goto('/chat/presets')
  const rail = page.getByRole('complementary', { name: '提示词' })
  await rail.getByRole('button', { name: '编剧顾问 的操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '移到其他提示词集', exact: true }).click()
  await page.getByRole('dialog').getByRole('option', { name: '短剧开发', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(rail.getByRole('button', { name: '短剧开发', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: '短剧开发', exact: true }).getByRole('button', { name: '编剧顾问', exact: true })).toBeVisible()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
})

async function transferFixture(page: Page) {
  const library = structuredClone(packs)
  const details = new Map([...presets, ...shortDramaPresets].map(preset => [preset.id, { ...preset, systemPrompt: '保持人物动机清晰。', lanesOnOlderRevision: 0 }]))
  const writes: Array<{ id: string; packId?: string; systemPrompt?: string }> = []
  let offline = false
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: library } }))
  await page.route(url => /^\/api\/free-chat\/presets\/[^/]+$/.test(url.pathname), async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    let current = details.get(id)!
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON()
      writes.push({ id, ...patch })
      if (offline && patch.packId) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Move unavailable' } } })
      current = { ...current, ...patch }
      if (patch.packId) {
        for (const pack of library) pack.presets = pack.presets.filter(preset => preset.id !== current.id)
        library.find(pack => pack.id === patch.packId)!.presets.push(current)
      }
      details.set(id, current)
    }
    await route.fulfill({ json: { item: current } })
  })
  return { library, writes, setOffline(value: boolean) { offline = value } }
}

test('dragging an edited prompt onto a closed folder saves first and keeps it selected', async ({ page }) => {
  await setup(page)
  const state = await transferFixture(page)
  await page.goto('/chat/presets')
  const rail = page.getByRole('complementary', { name: '提示词' })
  const target = rail.getByRole('button', { name: '短剧开发', exact: true })
  await expect(target).toHaveAttribute('aria-expanded', 'false')
  await page.getByLabel('系统提示词').fill('移动之前要保留的创作要求')
  await rail.getByRole('button', { name: '编剧顾问', exact: true }).locator('..').dragTo(target)
  const destination = page.getByRole('region', { name: '短剧开发', exact: true })
  await expect(destination.getByRole('button', { name: '编剧顾问', exact: true })).toBeVisible()
  await expect(page.getByLabel('系统提示词')).toHaveValue('移动之前要保留的创作要求')
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
  const saveIndex = state.writes.findIndex(write => write.systemPrompt === '移动之前要保留的创作要求')
  const moveIndex = state.writes.findIndex(write => write.packId === 'pack-2')
  expect(saveIndex).toBeGreaterThanOrEqual(0)
  expect(moveIndex).toBeGreaterThan(saveIndex)
  await page.screenshot({ path: `${shots}/creative-drag-move.png` })
})

test('dragging another prompt preserves the current editor and a failed move preserves its source', async ({ page }) => {
  await setup(page)
  const state = await transferFixture(page)
  await page.goto('/chat/presets')
  const rail = page.getByRole('complementary', { name: '提示词' })
  const sourceFolder = page.getByRole('region', { name: '我的提示词', exact: true })
  const target = rail.getByRole('button', { name: '短剧开发', exact: true })
  state.setOffline(true)
  await sourceFolder.getByRole('button', { name: '毒舌评审', exact: true }).locator('..').dragTo(target)
  await expect(page.getByText('Move unavailable', { exact: true })).toBeVisible()
  await expect(sourceFolder.getByRole('button', { name: '毒舌评审', exact: true })).toBeVisible()
  state.setOffline(false)
  await sourceFolder.getByRole('button', { name: '毒舌评审', exact: true }).locator('..').dragTo(target)
  await expect(page.getByRole('region', { name: '短剧开发', exact: true }).getByRole('button', { name: '毒舌评审', exact: true })).toBeVisible()
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('编剧顾问')
})

test('dragging within a folder still reorders without a cross-folder move', async ({ page }) => {
  await setup(page)
  const state = await transferFixture(page)
  let order: string[] | undefined
  await page.route(url => url.pathname === '/api/free-chat/packs/pack-1/presets/order', async route => {
    order = route.request().postDataJSON().ids
    const pack = state.library[0]!
    pack.presets.sort((left, right) => order!.indexOf(left.id) - order!.indexOf(right.id))
    await route.fulfill({ json: { ok: true } })
  })
  await page.goto('/chat/presets')
  const rail = page.getByRole('complementary', { name: '提示词' })
  await rail.getByRole('button', { name: '编剧顾问', exact: true }).locator('..').dragTo(rail.getByRole('button', { name: '毒舌评审', exact: true }).locator('..'))
  await expect.poll(() => order).toEqual(['p-critic', 'p-writer', 'p-planner'])
  expect(state.writes.some(write => write.packId)).toBe(false)
})

test('long prompt lists and full-length writing scroll independently with actions in view', async ({ page }) => {
  await setup(page)
  const longPresets = Array.from({ length: 160 }, (_, index) => ({ ...presets[1]!, id: `long-${index}`, name: `创作提示词 ${index + 1}` }))
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: [{ ...packs[0], presets: [presets[0], ...longPresets] }, packs[1]] } }))
  await page.route(url => url.pathname === '/api/free-chat/presets/p-writer', route => route.fulfill({ json: { item: { ...presets[0], systemPrompt: '这是用于验证超长正文滚动的创作要求。\n'.repeat(900), lanesOnOlderRevision: 0 } } }))
  await page.goto('/chat/presets')
  const nav = page.getByRole('navigation', { name: '提示词', exact: true })
  const prompt = page.getByLabel('系统提示词')
  const action = page.getByRole('button', { name: '在新对话中使用', exact: true })
  await expect(prompt).toHaveValue(/超长正文滚动/)
  const actionTop = (await action.boundingBox())!.y
  await nav.hover(); await page.mouse.wheel(0, 800)
  await expect.poll(() => nav.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  const railTop = await nav.evaluate(element => element.scrollTop)
  await prompt.hover(); await page.mouse.wheel(0, 1_200)
  await expect.poll(() => prompt.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expect(await nav.evaluate(element => element.scrollTop)).toBe(railTop)
  expect((await action.boundingBox())!.y).toBe(actionTop)
  expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0)
  await page.screenshot({ path: `${shots}/creative-long-content.png` })
  await page.setViewportSize({ width: 390, height: 600 })
  await expect(action).toBeVisible()
  await prompt.hover(); await page.mouse.wheel(0, 1_200)
  await expect(action).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  await page.screenshot({ path: `${shots}/creative-long-phone.png` })
})

test('the right toolbar uses the latest saved prompt when starting a conversation', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/presets')
  await expect(page.getByText('版本 3', { exact: true })).toBeVisible()
  await page.getByLabel('系统提示词').fill('最新的小说创作要求')
  await page.getByRole('button', { name: '在新对话中使用', exact: true }).click()
  await expect(page).toHaveURL(/preset=p-writer/)
  await expect(page.getByRole('heading', { name: '用「编剧顾问」开始' })).toBeVisible()
})

test('message actions are direct and run details appear above the reply', async ({ page }) => {
  await setup(page)
  let regeneration = false
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages/a5/trace', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => /a5.*regenerate/.test(url.pathname), async route => {
    regeneration = true
    await route.fulfill({ json: { item: messages.at(-1) } })
  })
  await page.goto('/chat/conv-1')
  const reply = page.locator('#free-chat-message-a5')
  await expect(reply.getByRole('button', { name: '更多', exact: true })).toHaveCount(0)
  for (const name of ['复制', '重新生成', '收录为产出物', '引用到输入框', '从这里分叉']) {
    await expect(reply.getByRole('button', { name, exact: true })).toBeVisible()
  }
  const traceButton = reply.getByRole('button', { name: '运行详情', exact: true })
  const traceBox = await traceButton.boundingBox()
  const textBox = await reply.getByText('三个问题：', { exact: false }).first().boundingBox()
  expect(traceBox!.y).toBeLessThan(textBox!.y)
  await traceButton.click()
  await expect(traceButton).toHaveAttribute('aria-expanded', 'true')
  await expect(reply.getByText('这条回答没有记录到模型调用。', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await traceButton.click()
  await expect(traceButton).toHaveAttribute('aria-expanded', 'false')
  await expect(reply.getByText('这条回答没有记录到模型调用。', { exact: true })).toBeHidden()
  await expect(traceButton).toBeFocused()
  await reply.getByRole('button', { name: '从这里分叉' }).click()
  await expect(page.getByRole('dialog', { name: /新线程/ })).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).first().click()
  await reply.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect.poll(() => regeneration).toBe(true)
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('documents stay beside an interactive chat, support search and scroll long writing independently', async ({ page }) => {
  await setup(page)
  const longOutputs = Array.from({ length: 60 }, (_, i) => ({ ...outputs[0], id: `doc-${i}`, name: `第 ${i + 1} 章`, preview: '**林晚**在等父亲。\n\n[车票](https://example.test)与海。' }))
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1', route => route.fulfill({ json: { item: { ...conversation, outputs: longOutputs } } }))
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/outputs/doc-59', route => route.fulfill({ json: { item: { ...longOutputs[59], content: Array.from({ length: 80 }, (_, i) => `## 第 ${i + 1} 节\n\n林晚第一次见到海，是在父亲的故事里。`).join('\n\n') } } }))
  await page.route(url => url.pathname.endsWith('/doc-59/revisions'), route => route.fulfill({ json: { items: [] } }))
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: /产出物/ }).first().click()
  const panel = page.getByRole('region', { name: '产出物', exact: true })
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
  await expect(panel.getByText('林晚在等父亲。 车票与海。').first()).toBeVisible()
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('文档打开时也能继续写')
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('文档打开时也能继续写')
  await panel.getByRole('textbox', { name: '搜索产出物' }).fill('第 1 章')
  await expect(panel.locator('li')).toHaveCount(1)
  await panel.getByRole('textbox', { name: '搜索产出物' }).fill('')
  const scroll = panel.locator('.overflow-y-auto')
  await scroll.evaluate(element => { element.scrollTop = element.scrollHeight })
  expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(300)
  await scroll.evaluate(element => { element.scrollTop = 0 })
  await page.screenshot({ path: `${shots}/document-list.png` })
  await panel.getByText('第 60 章', { exact: true }).click()
  await expect(panel.getByRole('heading', { name: '第 60 章', exact: true })).toBeVisible()
  const reader = panel.locator('.overflow-y-auto')
  await expect.poll(() => reader.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  expect(await panel.getByRole('heading', { name: '第 60 章', exact: true }).evaluate(element => getComputedStyle(element).fontSize)).toBe('20px')
  await reader.evaluate(element => { element.scrollTop = element.scrollHeight })
  await expect(panel.getByRole('heading', { name: '第 80 节', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: '引用', exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/document-long-reader.png` })
  await panel.getByRole('button', { name: '关闭产出物' }).click()
  await expect(panel).toHaveCount(0)
})

test('documents use a full-width mobile reader without horizontal overflow', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 650 })
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: /产出物/ }).first().click()
  const sheet = page.getByRole('dialog', { name: '产出物', exact: true })
  await sheet.getByText('人物小传', { exact: true }).click()
  await expect(sheet.getByRole('heading', { name: '人物小传', exact: true })).toBeVisible()
  await expect(sheet.getByRole('button', { name: '引用', exact: true })).toBeVisible()
  expect(await sheet.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect((await sheet.boundingBox())!.width).toBeGreaterThanOrEqual(389)
  await page.screenshot({ path: `${shots}/document-mobile.png` })
  await sheet.getByRole('button', { name: '返回', exact: true }).click()
  await expect(sheet.getByRole('tab', { name: /本对话/ })).toBeVisible()
  await sheet.getByRole('button', { name: '关闭产出物' }).click()
  await expect(sheet).toHaveCount(0)
})

test('document edits save a revision and historical content loads on demand', async ({ page }) => {
  await setup(page)
  let current = { ...outputs[0], content: '# 人物小传\n\n林默，32 岁。' }
  let saved: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1/outputs/out-1', async route => {
    if (route.request().method() === 'PATCH') {
      saved = route.request().postDataJSON()
      current = { ...current, ...saved, revision: 3 }
    }
    await route.fulfill({ json: { item: current } })
  })
  await page.route(url => url.pathname.endsWith('/out-1/revisions'), route => route.fulfill({ json: { items: [{ revision: 3, charCount: 50, createdAt: at(12) }, { revision: 1, charCount: 12, createdAt: at(2) }] } }))
  await page.route(url => url.pathname.endsWith('/out-1/revisions/1'), route => route.fulfill({ json: { item: { revision: 1, charCount: 12, createdAt: at(2), content: '最早的人物设定。' } } }))
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: /产出物/ }).first().click()
  const panel = page.getByRole('region', { name: '产出物', exact: true })
  await panel.getByText('人物小传', { exact: true }).click()
  await panel.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(panel.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
  await panel.getByRole('textbox', { name: '名称', exact: true }).fill('林默 · 人物小传')
  await panel.getByRole('textbox', { name: '内容', exact: true }).fill('## 动机\n\n他一直在追查那场雨夜的真相。')
  await panel.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved).toMatchObject({ name: '林默 · 人物小传', content: '## 动机\n\n他一直在追查那场雨夜的真相。' })
  await expect(panel.getByRole('heading', { name: '林默 · 人物小传', exact: true })).toBeVisible()
  await panel.getByRole('button', { name: '切换版本', exact: true }).click()
  await page.getByRole('menuitem', { name: /^版本 1/ }).click()
  await expect(panel.getByText('最早的人物设定。', { exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/document-history.png` })
  await panel.getByRole('button', { name: '回到当前版本', exact: true }).click()
  await expect(panel.getByText('他一直在追查那场雨夜的真相。', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: '编辑', exact: true }).click()
  await panel.getByRole('textbox', { name: '内容', exact: true }).fill('未保存的修改')
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('textbox', { name: '内容', exact: true })).toHaveValue('未保存的修改')
  await panel.getByRole('button', { name: '取消', exact: true }).click()
  await panel.getByRole('button', { name: '更多', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('删除「林默 · 人物小传」？')
  await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click()
  await expect(panel.getByRole('heading', { name: '林默 · 人物小传', exact: true })).toBeVisible()
})

test('empty outputs explain how to collect, and carried lanes read as status rails', async ({ page }) => {
  await setup(page)
  await page.route(url => url.pathname === '/api/free-chat/conversations/conv-1', route => route.fulfill({ json: { item: { ...conversation, outputs: [] } } }))
  await page.goto('/chat/conv-1')
  await page.getByRole('button', { name: /产出物/ }).first().click()
  const panel = page.getByRole('region', { name: '产出物', exact: true })
  for (const step of ['在回答下方点「收录为产出物」', '在任意线程输入 @ 引用它']) await expect(panel.getByText(step)).toBeVisible()
  await page.screenshot({ path: `${shots}/outputs-empty.png` })
  const browse = panel.getByRole('button', { name: '看看其他对话的产出物' })
  expect(await browse.evaluate(element => ({ border: getComputedStyle(element).borderTopColor, icons: element.querySelectorAll('svg').length })))
    .toEqual({ border: 'rgba(0, 0, 0, 0)', icons: 1 })
  await browse.click()
  await expect(panel.getByRole('tab', { name: /其他对话/ })).toHaveAttribute('aria-selected', 'true')
  await panel.getByRole('button', { name: '关闭产出物' }).click()

  const folded = page.getByRole('button', { name: /线程 1 · 编剧顾问/ }).first()
  await folded.click()
  const rails = page.getByRole('img', { name: '作为参考记录带入' })
  expect(await rails.first().evaluate(element => ({ border: getComputedStyle(element).borderLeftWidth, width: getComputedStyle(element).width }))).toEqual({ border: '0px', width: '2px' })
  await expect(page.getByRole('button', { name: '从这里分叉' }).first()).toBeAttached()
  await page.screenshot({ path: `${shots}/carried-rail.png` })
})

test('document typography and surfaces remain consistent across locales and themes', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  for (const locale of ['en', 'zh-Hans']) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(({ locale, theme }) => { localStorage.setItem('mina.locale', locale); localStorage.setItem('theme', theme) }, { locale, theme })
      await page.reload()
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
      await page.getByRole('button', { name: locale === 'en' ? /Outputs/ : /产出物/ }).first().click()
      const panel = page.getByRole('region', { name: locale === 'en' ? 'Outputs' : '产出物', exact: true })
      await panel.getByText('人物小传', { exact: true }).click()
      const title = panel.getByRole('heading', { name: '人物小传', exact: true })
      await expect(title).toBeVisible()
      expect(await title.evaluate(element => ({ size: getComputedStyle(element).fontSize, weight: getComputedStyle(element).fontWeight }))).toEqual({ size: '20px', weight: '600' })
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
      expect(await panel.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(await page.locator('main').evaluate(element => getComputedStyle(element.parentElement!).backgroundColor))
      await page.screenshot({ path: `${shots}/document-${locale}-${theme}.png` })
    }
  }
})

test('run details reuse the inline workbench timeline and load model calls only when a step opens', async ({ page }) => {
  await setup(page)
  let traceRequests = 0
  const runTimeline = { messageId: 'a5', runId: 'run-inline', threadId: 'conv-1', updatedAt: at(20), steps: [
    { stepId: 'context', kind: 'chain', state: 'complete', sequence: 1, eventSequence: 1, startedAt: at(18), finishedAt: at(19), data: { detailsVisible: true, includedTurns: 2, references: 1 } },
    { stepId: 'chain.generate', kind: 'llm', state: 'complete', sequence: 2, eventSequence: 2, startedAt: at(19), finishedAt: at(20), data: { detailsVisible: true, inputTokens: 20, outputTokens: 30, totalTokens: 50 } },
  ] }
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages', route => route.fulfill({ json: { items: messages.map(item => item.id === 'a5' ? { ...item, runTimeline } : item) } }))
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages/a5/trace', route => {
    traceRequests += 1
    return route.fulfill({ json: { items: [{ id: 'call-inline', runId: 'run-inline', threadId: 'conv-1', messageId: 'a5', stepId: 'chain.generate', purpose: 'generate', attempt: 1,
      credentialSource: 'system', providerName: 'test', requestSystem: '你是一位故事编辑。', requestMessages: [{ role: 'user', parts: [{ type: 'text', text: '检查人物动机。' }] }], responseText: '人物动机需要更明确的代价。', durationMs: 1000, inputTokens: 20, outputTokens: 30, startedAt: at(19), finishedAt: at(20) }] } })
  })
  await page.goto('/chat/conv-1')
  const reply = page.locator('#free-chat-message-a5')
  const toggle = reply.getByRole('button', { name: '运行详情', exact: true })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(traceRequests).toBe(0)
  await toggle.click()
  await expect(reply.getByRole('button', { name: /对话上下文/ })).toBeVisible()
  expect(traceRequests).toBe(0)
  await reply.getByRole('button', { name: /正在生成/ }).click()
  await expect(reply.getByText('你是一位故事编辑。', { exact: true })).toBeVisible()
  await expect(reply.getByText('人物动机需要更明确的代价。', { exact: true })).toBeVisible()
  expect(traceRequests).toBe(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('展开运行详情时继续写作')
  await page.screenshot({ path: `${shots}/run-details-inline.png` })
  await toggle.click()
  await expect(reply.getByText('你是一位故事编辑。', { exact: true })).toBeHidden()
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await reply.getByRole('button', { name: /正在生成/ }).click()
  await expect(reply.getByText('你是一位故事编辑。', { exact: true })).toBeVisible()
  expect(traceRequests).toBe(1)
})

test('older replies expand trace errors and retry inline on a phone', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 650 })
  let requests = 0
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages/a5/trace', route => {
    requests += 1
    return requests <= 2 ? route.fulfill({ status: 400, json: { error: { code: 'VALIDATION_FAILED', message: 'Unavailable' } } }) : route.fulfill({ json: { items: [] } })
  })
  await page.goto('/chat/conv-1')
  const reply = page.locator('#free-chat-message-a5')
  const toggle = reply.getByRole('button', { name: '运行详情', exact: true })
  expect(requests).toBe(0)
  await toggle.click()
  await expect(reply.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await reply.getByRole('button', { name: '重试', exact: true }).click()
  await expect(reply.getByText('这条回答没有记录到模型调用。', { exact: true })).toBeVisible()
  expect(requests).toBe(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
  await page.screenshot({ path: `${shots}/run-details-inline-phone.png` })
})

const systemPreset = { id: 'free_chat_system_preset_test', packId: 'free_chat_pack_system', name: '01长篇梗概', summary: '', revision: 1, sortOrder: 0, hidden: true, updatedAt: at(0) }
const systemPack = { id: systemPreset.packId, name: '', description: '', isDefault: false, sortOrder: -1, source: 'system', exportable: false, presets: [systemPreset], updatedAt: at(0) }

test('system presets remain selectable without fetching their protected content', async ({ page }) => {
  await setup(page)
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: [systemPack, ...packs] } }))
  let reads = 0
  await page.route(url => url.pathname === `/api/free-chat/presets/${systemPreset.id}`, route => { reads++; return route.fulfill({ status: 403, json: {} }) })
  await page.goto('/chat/presets')
  await expect(page.getByRole('heading', { name: systemPreset.name, exact: true })).toBeVisible()
  await expect(page.getByText('系统提示词正文仅向获准查看的用户开放，不影响使用。')).toBeVisible()
  await expect(page.getByRole('button', { name: '复制为个人提示词集' })).toHaveCount(0)
  expect(reads).toBe(0)
  await page.screenshot({ path: `${shots}/system-pack-private.png` })
  await page.getByRole('button', { name: '在新对话中使用', exact: true }).click()
  await expect(page.getByRole('heading', { name: `用「${systemPreset.name}」开始` })).toBeVisible()
})

test('administrators can read and copy a system pack into their own editable library', async ({ page }) => {
  await setup(page, { ...user, role: 'admin' })
  const readable = { ...systemPack, exportable: true, presets: [{ ...systemPreset, hidden: false }] }
  const copy = { ...packs[0]!, id: 'system-copy', name: '系统提示词集副本', isDefault: false, presets: [{ ...systemPreset, id: 'copy-preset', packId: 'system-copy', hidden: false }] }
  let copied = false
  await page.route(url => url.pathname === '/api/free-chat/packs', route => route.fulfill({ json: { items: [readable, ...packs, ...(copied ? [copy] : [])] } }))
  await page.route(url => url.pathname === `/api/free-chat/presets/${systemPreset.id}`, route => route.fulfill({ json: { item: { ...readable.presets[0], systemPrompt: '平台系统提示词全文', lanesOnOlderRevision: 0 } } }))
  await page.route(url => url.pathname === `/api/free-chat/packs/${systemPack.id}/export`, route => route.fulfill({ json: { data: { version: 'mina.free-chat-pack.v1', pack: { name: '', description: '' }, presets: [{ name: systemPreset.name, summary: '', systemPrompt: '平台系统提示词全文' }] } } }))
  await page.route(url => url.pathname === '/api/free-chat/packs/import', route => { copied = true; return route.fulfill({ json: { item: copy } }) })
  await page.goto('/chat/presets')
  await expect(page.getByText('平台系统提示词全文', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '系统提示词', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '复制为个人提示词集', exact: true }).click()
  await expect(page.getByRole('button', { name: '系统提示词集副本', exact: true })).toBeVisible()
  expect(copied).toBe(true)
})

test('administrators publish a personal free chat pack and reset to built-in defaults', async ({ page }) => {
  await setup(page, { ...user, role: 'admin' })
  let published = false
  let sourceId: string | undefined
  const status = () => ({ kind: 'free_chat', isOverridden: published, moduleCount: published ? 3 : 0, locales: published ? ['zh-Hans'] : [],
    ...(published ? { sourceName: '我的提示词', sourcePackageId: 'pack-1', promotedAt: at(0) } : {}) })
  await page.route(url => url.pathname === '/api/admin/packs', route => route.fulfill({ json: { items: [status()] } }))
  await page.route(url => url.pathname === '/api/admin/packs/free_chat/promote', route => {
    sourceId = route.request().postDataJSON().sourcePackageId
    published = true
    return route.fulfill({ json: { item: status() } })
  })
  await page.route(url => url.pathname === '/api/admin/packs/free_chat/reset', route => { published = false; return route.fulfill({ json: { item: status() } }) })
  await page.goto('/admin/packs')
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '自由对话提示词集', exact: true }) }).last()
  await card.getByRole('combobox').click()
  await page.getByRole('option', { name: '我的提示词', exact: true }).click()
  await card.getByRole('button', { name: '设为系统默认', exact: true }).click()
  await expect(card.getByText('我的提示词', { exact: true })).toBeVisible()
  expect(sourceId).toBe('pack-1')
  await page.screenshot({ path: `${shots}/admin-default-pack.png` })
  await card.getByRole('button', { name: '恢复内置默认', exact: true }).click()
  await expect(card.getByRole('button', { name: '恢复内置默认', exact: true })).toBeDisabled()
})

test('current threads fold consistently, remember the choice after reload, and remain foldable in filtered view', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  const current = page.getByRole('button', { name: /线程 2 · 毒舌评审/ }).first()
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await current.click()
  await expect(current).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#free-chat-message-a5')).toHaveCount(0)
  await page.reload()
  await expect(current).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: '线程详情', exact: true }).nth(1).click()
  await page.getByRole('button', { name: '只看这个线程', exact: true }).click()
  await expect(current).toHaveAttribute('aria-expanded', 'false')
  await current.click()
  await expect(page.locator('#free-chat-message-a5')).toBeVisible()
  await current.click()
  await expect(current).toHaveAttribute('aria-expanded', 'false')
  await page.screenshot({ path: `${shots}/current-thread-folded.png` })
})

test('timeline jumps open hidden current and historical messages without changing the sending thread', async ({ page }) => {
  await setup(page)
  await page.goto('/chat/conv-1')
  const current = page.getByRole('button', { name: /线程 2 · 毒舌评审/ }).first()
  await current.click()
  await page.locator('main header').getByRole('button', { name: '时间线', exact: true }).click()
  const outline = page.getByRole('region', { name: '时间线', exact: true })
  await outline.getByRole('button', { name: '挑一挑这个反派设定的毛病' }).first().click()
  await expect(page.locator('#free-chat-message-u4')).toBeVisible()
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await outline.getByRole('button', { name: /帮我写一个反派的人物小传/ }).first().click()
  await expect(page.locator('#free-chat-message-u0')).toBeVisible()
  await expect(page.getByRole('button', { name: '切换线程' }).first()).toContainText('线程 2')
})

test('folded threads stay folded throughout live updates and indicate generation and a new reply', async ({ page }) => {
  await setup(page)
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket('**/api/chat/threads/conv-1/events', route => {
    socket = route
    route.send(JSON.stringify({ id: 'connected-folding', threadId: 'conv-1', createdAt: at(20), type: 'chat.connected', protocol: 2 }))
  })
  await page.goto('/chat/conv-1')
  const current = page.getByRole('button', { name: /线程 2 · 毒舌评审/ }).first()
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => Boolean(socket)).toBe(true)
  await current.click()
  for (let index = 0; index < 3; index++) {
    socket!.send(JSON.stringify({ id: `folding-live-${index}`, threadId: 'conv-1', createdAt: at(21 + index), type: 'chat.message.updated',
      message: { ...messages[5], updatedAt: at(21 + index), status: 'streaming', parts: [{ type: 'text', text: `正在生成 ${index}` }] } }))
    await expect(current).toContainText('生成中')
    await expect(current).toHaveAttribute('aria-expanded', 'false')
  }
  socket!.send(JSON.stringify({ id: 'folding-complete', threadId: 'conv-1', createdAt: at(25), type: 'chat.message.updated',
    message: { ...messages[5], updatedAt: at(25), versions: { count: 3, selected: 3 }, parts: [{ type: 'text', text: '折叠状态下完成的新回复' }] } }))
  await expect(current).toContainText('有新回复')
  await expect(page.locator('#free-chat-message-a5')).toHaveCount(0)
  await current.click()
  await expect(page.getByText('折叠状态下完成的新回复', { exact: true })).toBeVisible()
  await expect(current).not.toContainText('有新回复')
})

test('explicit switching and sending reopen the target thread while preserving other folding choices', async ({ page }) => {
  await setup(page)
  await page.route('**/api/free-chat/conversations/conv-1/lanes/lane-1/activate', route => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/free-chat/conversations/conv-1/messages', route => route.fulfill({ json: { item: msg('sent-lane-1', 'lane-1', 'user', 6, '继续写作') } }))
  await page.goto('/chat/conv-1')
  const laneTwo = page.getByRole('button', { name: /线程 2 · 毒舌评审/ }).first()
  await laneTwo.click()
  await page.getByRole('button', { name: '切换线程', exact: true }).click()
  await page.getByRole('option', { name: /线程 1 · 编剧顾问/ }).click()
  const laneOne = page.getByRole('button', { name: /线程 1 · 编剧顾问/ }).first()
  await expect(laneOne).toHaveAttribute('aria-expanded', 'true')
  await expect(laneTwo).toHaveAttribute('aria-expanded', 'false')
  await laneOne.click()
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('继续写作')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(laneOne).toHaveAttribute('aria-expanded', 'true')
  await expect(laneTwo).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#free-chat-message-sent-lane-1')).toBeVisible()
})

test('genuine context errors explain advanced connection settings and retain the composer draft', async ({ page }) => {
  await setup(page)
  await page.route('**/api/free-chat/conversations/conv-1/messages', route => route.fulfill({ status: 422, json: { error: {
    code: 'FREE_CHAT_CONTEXT_TOO_LARGE', message: '内容超出上下文容量，请到我的连接的高级设置中核对模型能力。', locale: 'zh-Hans',
  } } }))
  await page.goto('/chat/conv-1')
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('需要保留的长篇创作输入')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByText('内容超出上下文容量，请到我的连接的高级设置中核对模型能力。')).toBeVisible()
  await expect(page.getByRole('button', { name: '前往我的连接', exact: true })).toBeVisible()
  await expect(input).toHaveValue('需要保留的长篇创作输入')
})

test('reading position survives reload and prepending an older page preserves a manual fold', async ({ page }) => {
  await setup(page)
  const history = Array.from({ length: 80 }, (_, index) => msg(`history-${index}`, 'lane-2', index % 2 ? 'assistant' : 'user', index,
    `第 ${index} 段：${'保留阅读位置。'.repeat(25)}`))
  let olderReads = 0
  await page.route(url => url.pathname === '/api/chat/threads/conv-1/messages', route => {
    const older = new URL(route.request().url()).searchParams.has('cursor')
    if (older) olderReads++
    return route.fulfill({ json: { items: older ? history.slice(0, 40) : history.slice(40), ...(older ? {} : { nextCursor: 'older' }) } })
  })
  await page.goto('/chat/conv-1')
  const target = page.locator('#free-chat-message-history-60')
  await target.scrollIntoViewIfNeeded()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mina.freeChat.position.conv-1') ?? '{}').atBottom)).toBe(false)
  const before = await page.evaluate(() => {
    const position = JSON.parse(localStorage.getItem('mina.freeChat.position.conv-1')!)
    return { messageId: position.messageId, offset: position.offset }
  })
  const readsBeforeRestore = olderReads
  await page.reload()
  await expect.poll(async () => page.evaluate(({ messageId, offset }) => {
    const element = document.getElementById(`free-chat-message-${messageId}`)
    const box = document.querySelector('[data-free-chat-timeline]')
    return element && box ? Math.abs(element.getBoundingClientRect().top - box.getBoundingClientRect().top - offset) : 9999
  }, before)).toBeLessThan(5)
  // The top sentinel must not race restoration by fetching a page from scrollTop=0.
  expect(olderReads).toBe(readsBeforeRestore)
  const row = page.getByRole('button', { name: /线程 2 · 毒舌评审/ }).first()
  await row.scrollIntoViewIfNeeded()
  await row.click()
  await expect.poll(() => olderReads).toBeGreaterThan(0)
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#free-chat-message-history-0')).toHaveCount(0)
  await row.click()
  await expect(page.locator('#free-chat-message-history-0')).toBeAttached()
})
