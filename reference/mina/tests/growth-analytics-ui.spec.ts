import { test, expect, type Page } from '@playwright/test'
import type { GrowthOverview } from '@mina/contracts/modules/growth'
import { themed, themeTokens } from './ui-theme'

const stamp = '2026-10-16T12:00:00.000Z'
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: stamp, updatedAt: stamp, role: 'admin' }
const member = { id: 'acct_lin', userId: 'user_lin', name: '林一', email: 'lin@example.test', tierId: 'pro', tierName: '专业版', source: 'purchase', startsAt: stamp, expiresAt: '2026-10-20T00:00:00.000Z', status: 'expiring', lastPaidAmountMinor: 3990, lastPaidAt: stamp }
const user = { ...admin, id: member.userId, displayName: member.name, email: member.email, role: 'user', accountId: member.id, accountStatus: 'active', status: 'active', accountRiskStatus: 'normal', riskStatus: 'normal', accountCreditBalance: 0, sessionCount: 0, membershipTierId: 'pro', membershipTierName: '专业版', membershipExpiresAt: member.expiresAt }
const order = { id: 'order_lin', orderNo: 'M202610160001', tierName: '专业版', durationDays: 30, amountMinor: 3990, currency: 'CNY', status: 'pending', createdAt: stamp, expiresAt: '2026-10-16T12:15:00.000Z', account: { id: member.id, userId: member.userId, name: member.name }, payment: { id: 'pay_lin', tradeNo: 'P202610160001', status: 'pending', provider: 'alipay', methodName: '支付宝' } }
const payment = { id: 'pay_lin', tradeNo: 'P202610160001', status: 'pending', provider: 'alipay', methodId: 'prod', methodName: '支付宝', amountMinor: 3990, currency: 'CNY', expiresAt: order.expiresAt, createdAt: stamp, events: [{ id: 'created', kind: 'created', source: 'request', createdAt: stamp }] }
const overview: GrowthOverview = {
  asOf: stamp, from: '2026-09-17', to: '2026-10-16', timeZone: 'UTC', currency: 'CNY', environment: 'production',
  summary: { amountMinor: 125880, paidOrderCount: 28, newPaidMemberCount: 19, activeMemberCount: 142, trialMemberCount: 23, expiringMemberCount: 8, pendingOrderCount: 3, paymentSuccessRate: 0.875 },
  trend: Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 8, 17 + i)).toISOString().slice(0, 10), amountMinor: i % 4 === 0 ? 0 : 3990 + i * 100, orderCount: i % 4 === 0 ? 0 : 1 + i % 3 })),
  tiers: [{ id: 'pro', name: '专业版', memberCount: 128, amountMinor: 100000 }, { id: 'studio', name: '工作室', memberCount: 14, amountMinor: 25880 }, { id: 'removed:old', name: 'Old tier', memberCount: 0, amountMinor: 1 }],
  methods: [{ id: 'prod', name: '支付宝', amountMinor: 125880, orderCount: 28 }],
}
const shots = 'temp/growth-analytics'

async function setup(page: Page, locale = 'zh-Hans') {
  const auth = { session: { id: 'session', userId: admin.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: admin }
  await page.addInitScript(({ auth, locale }) => {
    localStorage.setItem('mina.locale', locale)
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, locale })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: admin } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: { byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, revision: 0, source: 'env', growthEnabled: true } } }))
  await page.route(url => url.pathname === '/api/admin/growth/overview', route => route.fulfill({ json: { item: overview } }))
  await page.route(url => url.pathname === '/api/admin/growth/orders', route => route.fulfill({ json: { items: [order] } }))
  await page.route(url => url.pathname === '/api/admin/growth/members', route => route.fulfill({ json: { asOf: stamp, items: [member] } }))
  await page.route('**/api/admin/growth/tiers', route => route.fulfill({ json: { items: [
    { id: 'pro', name: '专业版', rank: 1, isDefault: false, windowHours: 5, imageLimit: 100, videoLimit: 50, tokenLimit: null, accountCount: 128, createdAt: stamp, updatedAt: stamp, plans: [] },
    { id: 'studio', name: '工作室', rank: 2, isDefault: false, windowHours: 5, imageLimit: null, videoLimit: null, tokenLimit: null, accountCount: 14, createdAt: stamp, updatedAt: stamp, plans: [] },
  ], enforcement: { enabled: true, revision: 1 }, defaultAccountCount: 0, platformStorageQuotaBytes: 1024 ** 3, storageOverageGraceDays: 30 } }))
  await page.route('**/api/admin/users/user_lin', route => route.fulfill({ json: { item: { user, sessions: [], ipUsage: [], authEvents: [] } } }))
  await page.route('**/api/admin/payments/pay_lin', route => route.fulfill({ json: { item: payment } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('overview exposes readable metrics, a switchable chart, URL date/environment state and measured project styling', async ({ page }) => {
  await setup(page)
  const requests: URL[] = []
  page.on('request', request => { if (request.url().includes('/api/admin/growth/overview')) requests.push(new URL(request.url())) })
  await page.goto('/admin/orders')
  await expect(page.getByRole('heading', { name: '增长概览', exact: true })).toHaveClass('sr-only')
  await expect(page.getByText('查看会员购买趋势、订单与会员情况。')).toHaveClass('sr-only')
  await expect(page.getByText('¥1,258.80', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('订单支付成功率 87.5%', { exact: true })).toBeVisible()
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible()
  await expect(page.getByText('Old tier', { exact: true })).toHaveCount(0)
  await page.getByRole('radio', { name: '订单量', exact: true }).click()
  await expect(page.getByRole('radio', { name: '订单量', exact: true })).toHaveAttribute('data-state', 'on')
  await page.getByRole('radio', { name: '近 7 天', exact: true }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('range')).toBe('7d')
  await page.getByRole('combobox', { name: '支付环境', exact: true }).click()
  await page.getByRole('option', { name: '测试支付', exact: true }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('environment')).toBe('sandbox')
  await expect(page).toHaveURL(/environment=sandbox/)
  const styles = await page.evaluate(() => {
    const title = [...document.querySelectorAll('h2')].find(el => el.textContent === '会员购买趋势')!
    const refresh = document.querySelector('button[aria-label="刷新"]')!
    const icon = refresh.querySelector('svg')!
    const control = getComputedStyle(refresh)
    const glyph = getComputedStyle(icon)
    const heading = getComputedStyle(title)
    const tabs = document.querySelector('[data-slot=tabs]')!
    const list = tabs.querySelector('[data-slot=tabs-list]')!
    const content = tabs.querySelector('[data-slot=tabs-content][data-state=active]')!
    const contentRect = content.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    const refreshRect = refresh.getBoundingClientRect()
    const metric = document.querySelector('dl dd')!
    return { titleSize: heading.fontSize, titleWeight: heading.fontWeight, font: heading.fontFamily, height: control.height, radius: control.borderRadius, icon: glyph.width, stroke: glyph.strokeWidth, titleColor: heading.color, direction: getComputedStyle(tabs).flexDirection, belowTabs: contentRect.top > listRect.bottom, contentWidth: contentRect.width, tabsWidth: tabs.getBoundingClientRect().width, tabSize: getComputedStyle(list.querySelector('button')!).fontSize, tabIcons: list.querySelectorAll('svg').length, refreshWidth: refreshRect.width, sameToolbarRow: Math.abs(refreshRect.top - listRect.top) < 2, metricSize: getComputedStyle(metric).fontSize, metricWeight: getComputedStyle(metric).fontWeight }
  })
  expect(styles).toMatchObject({ titleSize: '14px', titleWeight: '600', height: '32px', radius: '6px', icon: '16px', stroke: '1.75px', titleColor: themed.foreground, direction: 'column', belowTabs: true })
  expect(styles.contentWidth).toBeCloseTo(styles.tabsWidth, 0)
  expect(styles).toMatchObject({ tabSize: '13px', tabIcons: 0, refreshWidth: 32, sameToolbarRow: true, metricSize: '30px', metricWeight: '500' })
  expect(styles.font).toContain('Inter')
  await page.screenshot({ path: `${shots}/overview-desktop.png`, fullPage: true })
  // The populated chart in the dark theme: its grid and bars come from the dark tokens.
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(page.locator('.recharts-cartesian-grid-horizontal line').first()).toHaveCSS('stroke', themeTokens.dark.accent)
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible()
  await page.screenshot({ path: `${shots}/overview-desktop-dark.png`, fullPage: true })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  await page.getByRole('button', { name: '7 天内到期 8 人' }).click()
  await expect(page).toHaveURL(/view=members/)
  await expect(page).toHaveURL(/memberStatus=expiring/)
  await expect(page.getByRole('button', { name: /林一/ })).toBeVisible()
})

test('member filters, search and keyset pages survive refresh and return to all tiers', async ({ page }) => {
  await setup(page)
  const requests: URL[] = []
  await page.route(url => url.pathname === '/api/admin/growth/members', route => {
    const url = new URL(route.request().url())
    requests.push(url)
    return route.fulfill({ json: { asOf: stamp, items: url.searchParams.has('cursor') ? [{ ...member, id: 'acct_zhou', userId: 'user_zhou', name: '周舟', email: 'zhou@example.test' }] : [member], ...(url.searchParams.has('cursor') ? {} : { nextCursor: member.id }) } })
  })
  await page.goto('/admin/orders?view=members')
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await expect(page.getByRole('button', { name: /周舟/ })).toBeVisible()
  expect(requests.at(-1)?.searchParams.get('cursor')).toBe(member.id)
  await page.getByRole('combobox', { name: '会员等级', exact: true }).click()
  await page.getByRole('option', { name: '专业版', exact: true }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('tierId')).toBe('pro')
  await page.getByRole('combobox', { name: '会员来源', exact: true }).click()
  await page.getByRole('option', { name: '购买', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索会员姓名、邮箱或手机号' }).fill('林一')
  await expect.poll(() => requests.at(-1)?.searchParams.get('q')).toBe('林一')
  await page.reload()
  await expect(page.getByRole('textbox', { name: '搜索会员姓名、邮箱或手机号' })).toHaveValue('林一')
  await expect(page.getByRole('combobox', { name: '会员来源' })).toContainText('购买')
  await page.getByRole('combobox', { name: '会员等级' }).click()
  await page.getByRole('option', { name: '全部', exact: true }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('tierId')).toBeNull()
  await page.getByRole('button', { name: '清除筛选', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '搜索会员姓名、邮箱或手机号' })).toHaveValue('')
  await expect.poll(() => requests.at(-1)?.searchParams.get('source')).toBeNull()
  await page.screenshot({ path: `${shots}/members-desktop.png`, fullPage: true })
})

test('member details hand off to existing user details and membership editor, and link to the user orders', async ({ page }) => {
  await setup(page)
  let saved: Record<string, unknown> | undefined
  let memberReads = 0
  page.on('request', req => { if (new URL(req.url()).pathname === '/api/admin/growth/members') memberReads++ })
  await page.route('**/api/admin/growth/users/user_lin/membership', async route => {
    saved = route.request().postDataJSON()
    await route.fulfill({ json: { item: user } })
  })
  await page.goto('/admin/orders?view=members')
  await page.getByRole('button', { name: /林一/ }).click()
  await page.getByRole('button', { name: '查看用户详情', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.getByRole('dialog').getByRole('button', { name: /技术标识/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: /林一/ }).click()
  await page.getByRole('button', { name: '调整会员', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '设置会员等级' })).toBeVisible()
  await dialog.getByRole('radio', { name: '长期有效', exact: true }).click()
  const readsBefore = memberReads
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(saved).toEqual({ tierId: 'pro', expiresAt: null })
  await expect.poll(() => memberReads).toBeGreaterThan(readsBefore)
  await page.getByRole('button', { name: /林一/ }).click()
  await page.getByRole('button', { name: '查看此用户订单', exact: true }).click()
  await expect(page).toHaveURL(/userId=user_lin/)
  await expect(page.getByText('已筛选此用户的订单')).toBeVisible()
  await expect(page.getByRole('button', { name: /M202610160001/ })).toBeVisible()
})

test('order filters paginate, payment sync reloads the selected order, and closing an order preserves the detail flow', async ({ page }) => {
  await setup(page)
  let synced = false
  let cancelled = false
  const requests: URL[] = []
  await page.route(url => url.pathname === '/api/admin/growth/orders', route => {
    const url = new URL(route.request().url()); requests.push(url)
    return route.fulfill({ json: { items: url.searchParams.has('cursor') ? [{ ...order, id: 'order_next', orderNo: 'M202610160002' }] : [order], ...(url.searchParams.has('cursor') ? {} : { nextCursor: 'next' }) } })
  })
  await page.route('**/api/admin/payments/pay_lin/sync', async route => {
    synced = true
    await route.fulfill({ json: { item: { ...payment, status: 'succeeded', paidAt: stamp } } })
  })
  await page.route('**/api/admin/growth/orders/order_lin', route => route.fulfill({ json: { item: { ...order, status: synced ? 'paid' : 'pending', ...(synced ? { paidAt: stamp } : {}) } } }))
  await page.route('**/api/admin/growth/orders/order_lin/cancel', async route => {
    cancelled = true
    await route.fulfill({ json: { item: { ...order, status: 'cancelled' } } })
  })
  await page.goto('/admin/orders?view=orders')
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await expect(page.getByRole('button', { name: /M202610160002/ })).toBeVisible()
  await page.getByRole('textbox', { name: '搜索订单号或档位' }).fill('M202610')
  await expect.poll(() => requests.at(-1)?.searchParams.get('q')).toBe('M202610')
  expect(requests.at(-1)?.searchParams.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  await page.getByRole('button', { name: /M202610160001/ }).click()
  await page.getByRole('button', { name: '向渠道核对', exact: true }).click()
  await expect(page.getByRole('dialog').getByText('已支付', { exact: true }).first()).toBeVisible()
  expect(synced).toBe(true)
  await expect(page.getByRole('button', { name: '关闭订单', exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/order-detail.png` })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /M202610160001/ }).click()
  await page.getByRole('button', { name: '关闭订单', exact: true }).click()
  await expect(page.getByRole('dialog').getByText('已取消', { exact: true })).toBeVisible()
  expect(cancelled).toBe(true)
})

test('custom dates validate before fetching, and failed reads offer retry without hiding recent orders', async ({ page }) => {
  await setup(page)
  let fail = true
  let reads = 0
  await page.route(url => url.pathname === '/api/admin/growth/overview', route => {
    reads++
    return fail ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Analytics unavailable' } } }) : route.fulfill({ json: { item: overview } })
  })
  await page.goto('/admin/orders?range=custom&from=2026-10-16&to=2026-10-15')
  await expect(page.getByRole('alert')).toContainText('请选择起止日期')
  expect(reads).toBe(0)
  await expect(page.getByRole('button', { name: /M202610160001/ })).toBeVisible()
  await page.getByRole('radio', { name: '近 7 天', exact: true }).click()
  await expect(page.getByText('Analytics unavailable')).toBeVisible({ timeout: 20_000 })
  fail = false
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByText('当前有效会员', { exact: true })).toBeVisible()
  await page.getByRole('radio', { name: '自定义', exact: true }).click()
  await page.getByRole('button', { name: /2026年10月16日/ }).click()
  await expect(page.locator('[data-slot=calendar]')).toBeVisible()
  // The picker shows two months side by side; each day button names its own date.
  await page.locator('[data-slot=calendar] button[data-day="2026/10/1"]').click()
  await page.locator('[data-slot=calendar] button[data-day="2026/10/10"]').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page).toHaveURL(/from=2026-10-01/)
  await expect(page).toHaveURL(/to=2026-10-10/)
  await page.keyboard.press('Escape')
  await page.goto('/admin/orders?range=custom&from=2026-10-01&to=2026-10-16')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('empty data, both locales, dark tokens and phone-width layouts remain usable', async ({ page }) => {
  await setup(page, 'en')
  await page.goto('/admin/orders')
  await expect(page.getByRole('heading', { name: 'Growth overview', exact: true })).toHaveClass('sr-only')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByText('Current members', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/overview-mobile-en.png`, fullPage: true })
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(page.locator('body')).toHaveCSS('background-color', themeTokens.dark.background)
  await expect(page.locator('dl dd').first()).toHaveCSS('color', themeTokens.dark.foreground)
  await page.screenshot({ path: `${shots}/overview-mobile-dark.png`, fullPage: true })
  await page.getByRole('tab', { name: 'Members', exact: true }).click()
  await expect(page.getByRole('button', { name: /林一/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/members-mobile-en.png`, fullPage: true })
  await page.route(url => url.pathname === '/api/admin/growth/overview', route => route.fulfill({ json: { item: { ...overview, summary: { ...overview.summary, paidOrderCount: 0, amountMinor: 0, paymentSuccessRate: null }, trend: overview.trend.map(day => ({ ...day, orderCount: 0, amountMinor: 0 })), methods: [], tiers: [] } } }))
  await page.goto('/admin/orders?range=90d')
  await expect(page.getByText('No successful payments in this period. Try a wider date range.')).toBeVisible()
  await expect(page.getByText('Order payment success rate —', { exact: true })).toBeVisible()
  await expect(page.getByText('No members match these filters')).toBeVisible()
})

test('the zero-payment overview retains a quiet plot and a compact composition on desktop and phone', async ({ page }) => {
  await setup(page)
  await page.route(url => url.pathname === '/api/admin/growth/overview', route => route.fulfill({ json: { item: {
    ...overview,
    summary: { amountMinor: 0, paidOrderCount: 0, newPaidMemberCount: 0, activeMemberCount: 1, trialMemberCount: 0, expiringMemberCount: 0, pendingOrderCount: 0, paymentSuccessRate: null },
    trend: overview.trend.map(day => ({ ...day, orderCount: 0, amountMinor: 0 })),
    tiers: [{ id: 'pro', name: '工作室版', memberCount: 1, amountMinor: 0 }], methods: [],
  } } }))
  await page.goto('/admin/orders')
  await expect(page.getByText('等待第一笔成功支付')).toBeVisible()
  const chart = page.getByRole('region', { name: '会员购买趋势' })
  const grid = chart.locator('.recharts-cartesian-grid-horizontal line')
  await expect(grid.first()).toBeAttached()
  await expect(grid.first()).toHaveCSS('stroke', themed.accent)
  expect(await grid.first().evaluate(line => line.getBoundingClientRect().width)).toBeGreaterThan(300)
  await expect(chart.getByText('10月16日', { exact: true })).toBeVisible()
  const trend = await chart.boundingBox()
  const membership = await page.getByRole('heading', { name: '会员构成' }).boundingBox()
  expect(membership!.x).toBeGreaterThan(trend!.x + trend!.width)
  await expect(page.getByRole('heading', { name: '最近订单' })).toBeInViewport()
  await page.screenshot({ path: `${shots}/overview-empty-desktop.png`, fullPage: true })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: `${shots}/overview-empty-mobile.png`, fullPage: true })
})

test('member and order list failures can be retried and empty filtered results stay explicit', async ({ page }) => {
  await setup(page)
  let fail = true
  await page.route(url => url.pathname === '/api/admin/growth/members', route => fail
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Members unavailable' } } })
    : route.fulfill({ json: { asOf: stamp, items: [] } }))
  await page.goto('/admin/orders?view=members&memberStatus=expired')
  await expect(page.getByText('Members unavailable')).toBeVisible({ timeout: 20_000 })
  fail = false
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByText('暂无符合条件的会员')).toBeVisible()
  fail = true
  await page.route(url => url.pathname === '/api/admin/growth/orders', route => fail
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Orders unavailable' } } })
    : route.fulfill({ json: { items: [] } }))
  await page.getByRole('tab', { name: '订单', exact: true }).click()
  await expect(page.getByText('Orders unavailable')).toBeVisible({ timeout: 20_000 })
  fail = false
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.getByRole('row').last()).toContainText('暂无')
})
