import { test, expect, type Page } from '@playwright/test'

const stamp = '2026-10-21T08:00:00.000Z'
const shots = process.env.ADMIN_SHOTS_DIR

async function signIn(page: Page, role: 'admin' | 'operator') {
  const user = { id: `user-${role}`, username: role, displayName: role === 'admin' ? '林一' : '运营小周', email: `${role}@example.test`, createdAt: stamp, updatedAt: stamp, role }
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
  await page.setViewportSize({ width: 1440, height: 1000 })
}
const rail = (page: Page) => page.getByRole('navigation', { name: '管理后台' })
const groups = ['增长', '创意市场', '内容', '用户与账户', 'AI 与模型', '平台与安全']

test('the administration rail folds into groups and opens the one holding the current page', async ({ page }) => {
  await signIn(page, 'admin')
  await page.goto('/admin/tasks')
  for (const name of groups) await expect(rail(page).getByRole('button', { name })).toBeVisible()
  await expect(rail(page).getByRole('button', { name: '用户与账户' })).toHaveAttribute('aria-expanded', 'true')
  await expect(rail(page).getByRole('link', { name: '平台任务' })).toHaveAttribute('aria-current', 'page')
  // Folded groups hide their pages, and the pages carry no icons of their own.
  await expect(rail(page).getByRole('link', { name: '增长概览' })).toHaveCount(0)
  expect(await rail(page).getByRole('link', { name: '平台任务' }).locator('svg').count()).toBe(0)
  if (shots) await page.screenshot({ path: `${shots}/rail-admin.png` })

  await rail(page).getByRole('button', { name: '增长' }).click()
  await expect(rail(page).getByRole('link', { name: '积分充值' })).toBeVisible()
  await expect(rail(page).getByRole('link', { name: '社区' })).toHaveCount(0)
  // An opened group stays open in this browser.
  await page.reload()
  await expect(rail(page).getByRole('button', { name: '增长' })).toHaveAttribute('aria-expanded', 'true')
  await rail(page).getByRole('button', { name: '增长' }).click()
  await expect(rail(page).getByRole('link', { name: '增长概览' })).toHaveCount(0)
})

test('an operator sees only growth, the creative market and content', async ({ page }) => {
  await signIn(page, 'operator')
  await page.goto('/assets')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '管理后台' })).toHaveAttribute('href', '/admin/orders')
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/orders(\?|$)/)
  for (const name of groups.slice(0, 3)) await expect(rail(page).getByRole('button', { name })).toBeVisible()
  for (const name of groups.slice(3)) await expect(rail(page).getByRole('button', { name })).toHaveCount(0)
  await rail(page).getByRole('button', { name: '内容' }).click()
  for (const name of ['社区', '风格模板', '系统提示词包']) await expect(rail(page).getByRole('link', { name })).toBeVisible()
  if (shots) await page.screenshot({ path: `${shots}/rail-operator.png` })
  // A system page refuses an operator even by its address.
  await page.goto('/admin/users')
  await expect(page.getByText('需要管理员权限才能访问该页面。')).toBeVisible()
})

const packs = [
  { id: 'pack-10', amountMinor: 1_000, credits: 100, bonusCredits: 0 },
  { id: 'pack-30', amountMinor: 3_000, credits: 300, bonusCredits: 15 },
  { id: 'pack-68', amountMinor: 6_800, credits: 680, bonusCredits: 50 },
]

test('credit packs read as a table with their value per yuan, preview the buyer cards and save cheapest first', async ({ page }) => {
  await signIn(page, 'operator')
  let saved: { config: { enabled: boolean; packs: typeof packs }; expectedRevision: number } | undefined
  await page.route(url => url.pathname === '/api/admin/billing/credit-top-up', route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { item: { config: saved!.config, defaults: { enabled: true, packs }, source: 'database', revision: 4, updatedAt: stamp } } })
    }
    return route.fulfill({ json: { item: { config: { enabled: true, packs }, defaults: { enabled: true, packs }, source: 'database', revision: 3, updatedAt: stamp } } })
  })
  await page.goto('/admin/credit-top-up')
  await expect(rail(page).getByRole('link', { name: '积分充值' })).toHaveAttribute('aria-current', 'page')
  const second = page.getByRole('group', { name: '档位 2' })
  await expect(second.getByText('合计 315 积分')).toBeVisible()
  await expect(second.getByText('每元 10.5 积分')).toBeVisible()
  const preview = page.getByRole('complementary', { name: '用户看到的样子' })
  await expect(preview.getByRole('radio')).toHaveCount(3)

  // A dearer pack at a worse rate is flagged, not refused.
  const third = page.getByRole('group', { name: '档位 3' })
  await third.getByRole('spinbutton', { name: '档位 3 到账积分' }).fill('200')
  await third.getByRole('spinbutton', { name: '档位 3 到账积分' }).blur()
  await expect(third.getByText('比更便宜的档位还不划算', { exact: false })).toBeVisible()
  await third.getByRole('spinbutton', { name: '档位 3 到账积分' }).fill('680')
  await third.getByRole('spinbutton', { name: '档位 3 到账积分' }).blur()

  // A new pack doubles the dearest one; a cheaper price typed into it moves it first on save.
  await page.getByRole('button', { name: '添加档位' }).click()
  const fourth = page.getByRole('group', { name: '档位 4' })
  await expect(fourth.getByText('合计 1,360 积分')).toBeVisible()
  await fourth.getByRole('spinbutton', { name: '档位 4 售价' }).fill('6')
  await fourth.getByRole('spinbutton', { name: '档位 4 售价' }).blur()
  if (shots) await page.screenshot({ path: `${shots}/credit-top-up.png`, fullPage: true })
  await expect(page.getByText('有未保存的修改')).toBeVisible()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved?.expectedRevision).toBe(3)
  expect(saved!.config.packs.map(pack => pack.amountMinor)).toEqual([600, 1_000, 3_000, 6_800])
})

test('the credit packs page fits a phone', async ({ page }) => {
  await signIn(page, 'admin')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(url => url.pathname === '/api/admin/billing/credit-top-up', route =>
    route.fulfill({ json: { item: { config: { enabled: false, packs }, defaults: { enabled: true, packs }, source: 'database', revision: 1, updatedAt: stamp } } }))
  await page.goto('/admin/credit-top-up')
  await expect(page.getByText('积分充值已关闭，用户目前看不到这些档位。')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  if (shots) await page.screenshot({ path: `${shots}/credit-top-up-mobile.png`, fullPage: true })
})
