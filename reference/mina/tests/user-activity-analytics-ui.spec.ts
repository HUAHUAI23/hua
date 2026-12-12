import { test, expect, type Page } from '@playwright/test'

const stamp = '2026-10-16T12:00:00.000Z'
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: stamp, updatedAt: stamp, role: 'admin' }
const summary = { websiteVisitors: 24, activeUsers: 16, newUsers: 7, visitorToUseRate: 0.5, imageTasks: 48,
  videoTasks: 12, succeededTasks: 52, totalTasks: 60, taskSuccessRate: 52 / 60, aiCalls: 86, rechargeAmount: 1280, rechargeCurrency: 'CNY', rechargeUsers: 7 }
const overview = { asOf: stamp, from: '2026-09-17', to: '2026-10-16', timeZone: 'UTC', summary,
  trend: Array.from({ length: 30 }, (_, index) => ({ date: new Date(Date.UTC(2026, 8, 17 + index)).toISOString().slice(0, 10), websiteVisitors: index % 3 ? 12 + index % 7 : 0, newUsers: index % 4 ? 2 + index % 4 : 0, activeUsers: index % 3 ? 4 + index % 8 : 0 })) }
const users = [{ id: 'user_lin', name: '林一', email: 'lin@example.test', phone: null, lastActiveAt: stamp, activeDays: 12,
  imageTasks: 18, videoTasks: 5, aiCalls: 22, recharge30dAmount: 399 }]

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
  await page.route(url => url.pathname === '/api/admin/user-activity/overview', route => route.fulfill({ json: { item: overview } }))
  await page.route(url => url.pathname === '/api/admin/user-activity/users', route => {
    const request = new URL(route.request().url())
    return route.fulfill({ json: { asOf: stamp, items: request.searchParams.get('q') === 'missing' ? [] : users,
      ...(request.searchParams.has('cursor') ? {} : { nextCursor: '399~user_lin' }) } })
  })
  await page.route(url => url.pathname === '/api/admin/user-activity/visitors', route => route.fulfill({ json: { date: '2026-10-16', items: [{ id: 'visitor_1', name: '访问用户', email: 'visit@example.test', phone: null, firstVisitedAt: stamp }] } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('activity page shows the core metrics, trends, and paginated searchable user list', async ({ page }) => {
  await setup(page)
  let visitReports = 0
  await page.route('**/api/user-activity/visit', route => { visitReports += 1; return route.fulfill({ json: { recorded: true } }) })
  const requests: URL[] = []
  page.on('request', request => { if (request.url().includes('/api/admin/user-activity')) requests.push(new URL(request.url())) })
  await page.goto('/admin/user-activity')
  await expect.poll(() => visitReports).toBe(1)
  await expect(page.getByRole('heading', { name: '用户活跃度分析', exact: true })).toBeVisible()
  const growthNav = page.getByRole('navigation', { name: '管理后台' }).getByRole('link')
  const growthLabels = await growthNav.allTextContents()
  expect(growthLabels.indexOf('增长概览')).toBeLessThan(growthLabels.indexOf('用户活跃度'))
  expect(growthLabels.indexOf('用户活跃度')).toBeLessThan(growthLabels.indexOf('会员等级'))
  expect(growthLabels.indexOf('会员等级')).toBeLessThan(growthLabels.indexOf('试用与准入'))
  expect(growthLabels.indexOf('试用与准入')).toBeLessThan(growthLabels.indexOf('邀请策略'))
  expect(growthLabels.indexOf('邀请策略')).toBeLessThan(growthLabels.indexOf('营销开关'))
  await expect(page.getByLabel('活跃概览').getByText('有效活跃用户', { exact: true })).toBeVisible()
  const metricPositions = await page.getByLabel('活跃概览').locator('dl > div').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
  expect(new Set(metricPositions).size).toBe(1)
  await expect(page.getByText('访问使用转化率', { exact: true })).toBeVisible()
  await expect(page.getByText('新增用户', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: '每日访问用户' })).toBeVisible()
  await expect(page.getByRole('row', { name: /访问用户/ })).toBeVisible()
  await expect(page.getByText('图片任务', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('¥1,280.00', { exact: true })).toBeVisible()
  await expect(page.getByRole('row', { name: /林一/ })).toBeVisible()
  await expect(page.locator('.recharts-line')).toHaveCount(3)
  await page.reload()
  await expect.poll(() => visitReports).toBe(1)
  await expect(page.locator('.recharts-line')).toHaveCount(3)
  await page.getByRole('button', { name: /新增用户/ }).first().click()
  await expect(page.locator('.recharts-line')).toHaveCount(2)
  await page.getByRole('button', { name: /新增用户/ }).first().click()
  await expect(page.locator('.recharts-line')).toHaveCount(3)

  await page.getByRole('radio', { name: '近 7 天', exact: true }).click()
  await expect.poll(() => requests.findLast(url => url.pathname.endsWith('/overview'))?.searchParams.get('range')).toBe('7d')
  await page.getByRole('textbox', { name: '搜索用户名、邮箱或手机号' }).first().fill('missing')
  await expect(page.getByText('当前范围内没有符合条件的活跃用户。')).toBeVisible()
  await page.getByRole('button', { name: /图片任务/ }).click()
  await expect.poll(() => requests.findLast(url => url.pathname.endsWith('/users'))?.searchParams.get('sort')).toBe('imageTasks')
  await page.screenshot({ path: 'temp/user-activity/desktop.png', fullPage: true })
})

test('custom range and controls remain usable on a narrow viewport', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/user-activity')
  await page.getByRole('radio', { name: '自定义', exact: true }).click()
  await expect(page.getByRole('button', { name: /选择日期范围/ })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
  expect(overflow).toBe(false)
  await page.screenshot({ path: 'temp/user-activity/mobile.png', fullPage: true })
})
