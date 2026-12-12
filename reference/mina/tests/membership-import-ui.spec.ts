import { test, expect, type Page } from '@playwright/test'
import { themed } from './ui-theme'

const stamp = '2026-11-12T08:00:00.000Z'
const tier = { id: 'pro', name: '进阶会员', description: '', highlights: [], rank: 1, isDefault: false, accountCount: 0, windowHours: 24, imageLimit: 100, videoLimit: 10, tokenLimit: 10000, storageQuotaBytes: null, plans: [], createdAt: stamp, updatedAt: stamp }
const preview = { worksheet: '学员', worksheets: ['学员', '其他'], tierId: 'pro', readyRows: 1, rows: [
  { rowNumber: 2, phone: '+8613800138000', months: 1, currentTierName: '基础会员', currentExpiresAt: '2030-01-31T12:00:00.000Z', projectedExpiresAt: '2030-02-28T12:00:00.000Z' },
  { rowNumber: 3, phone: '+8613900139000', months: 3, issue: 'user_not_found' },
] }
const batch = { id: 'batch-test', tierId: 'pro', tierName: '进阶会员', status: 'processing', totalRows: 1, grantedRows: 0, problemRows: 0, createdAt: stamp, items: [{ rowNumber: 2, phone: '+8613800138000', months: 1, status: 'pending' }] }
const completed = { ...batch, status: 'completed', grantedRows: 1, items: [{ ...batch.items[0], status: 'granted', currentTierName: '基础会员', currentExpiresAt: '2030-01-31T12:00:00.000Z', grantedExpiresAt: '2030-02-28T12:00:00.000Z' }] }

async function setup(page: Page, role = 'admin', locale = 'zh-Hans') {
  const user = { id: 'test-user', username: 'test', displayName: '管理员', role, createdAt: stamp, updatedAt: stamp }
  const auth = { user, session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' } }
  await page.addInitScript(({ auth, locale }) => { localStorage.setItem('mina.locale', locale); localStorage.setItem('mina.auth.session', JSON.stringify(auth)) }, { auth, locale })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: { byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, marketEnabled: false, communityVisible: false, revision: 0, source: 'env', growthEnabled: true } } }))
  await page.route('**/api/admin/growth/tiers', route => route.fulfill({ json: { items: [tier], defaultAccountCount: 0, enforcement: { enabled: true, revision: 1 }, platformStorageQuotaBytes: 1000000000 } }))
  await page.route('**/api/admin/growth/membership-import/batches', route => route.fulfill({ json: { items: [] } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('admin uploads, previews issues, confirms only valid rows and sees the completed grant; styles use theme tokens', async ({ page }) => {
  await setup(page)
  let submitted: { rows: unknown[]; idempotencyKey: string; tierId: string } | undefined
  let runCount = 0
  await page.route('**/api/admin/growth/membership-import/inspect', route => route.fulfill({ json: { worksheets: ['学员', '其他'] } }))
  await page.route('**/api/admin/growth/membership-import/preview', route => route.fulfill({ json: preview }))
  await page.route('**/api/admin/growth/membership-import/batches', route => {
    if (route.request().method() === 'POST') { submitted = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { item: batch } }) }
    return route.fulfill({ json: { items: runCount ? [completed] : [] } })
  })
  await page.route('**/api/admin/growth/membership-import/batches/batch-test', route => route.fulfill({ json: { item: runCount ? completed : batch } }))
  await page.route('**/api/admin/growth/membership-import/batches/batch-test/run', route => { runCount++; return route.fulfill({ json: { item: completed } }) })
  await page.goto('/admin/membership-import')
  await expect(page.getByRole('link', { name: '批量赠送会员', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: '批量赠送会员', exact: true })).toHaveCount(1)
  await expect(page.locator('header').getByText('上传学员名单，核对后统一赠送会员。仅管理员可操作。')).toHaveCount(0)
  const rules = page.getByRole('button', { name: 'Excel 填写规范', exact: true })
  await expect(rules).toHaveAttribute('aria-expanded', 'false')
  await rules.click()
  await expect(rules).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('第一行须包含这两个表头，名称须完全一致；其他列可保留，系统会忽略。')).toBeVisible()
  await rules.click()
  const setupHeight = await page.getByRole('region', { name: '导入设置' }).evaluate(element => element.getBoundingClientRect().height)
  expect(setupHeight).toBeLessThan(300)
  await page.screenshot({ path: 'temp/membership-import-empty-' + (process.env.MINA_UI_THEME ?? 'light') + '.png', fullPage: true })
  await expect(page.getByRole('button', { name: '预览赠送结果', exact: true })).toBeDisabled()
  await page.locator('input[type=file]').setInputFiles({ name: 'students.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('fixture') })
  await expect(page.getByText(/已读取 2 个工作表/)).toBeVisible()
  await page.getByRole('combobox', { name: '赠送的会员等级' }).click()
  await page.getByRole('option', { name: '进阶会员' }).click()
  const button = page.getByRole('button', { name: '预览赠送结果', exact: true })
  await expect(button).toBeEnabled()
  await expect(button).toHaveCSS('background-color', themed.foreground)
  await expect(button).toHaveCSS('color', themed.background)
  await expect(page.getByRole('complementary', { name: 'Excel 填写规范' })).toHaveCSS('background-color', themed.muted)
  await button.click()
  await expect(page.getByText('可赠送 1 人，需处理 1 行')).toBeVisible()
  await expect(page.getByText('未找到注册用户', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/membership-import-preview-' + (process.env.MINA_UI_THEME ?? 'light') + '.png', fullPage: true })
  await page.getByRole('radio', { name: '仅问题行' }).click()
  await expect(page.getByRole('radio', { name: '仅问题行' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('cell', { name: '+8613800138000', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '赠送给 1 人' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('进阶会员')
  await dialog.getByRole('button', { name: '确认并开始赠送' }).click()
  await expect(page.getByText('赠送已完成', { exact: true })).toBeVisible()
  expect(submitted?.rows).toEqual([{ rowNumber: 2, phone: '+8613800138000', months: 1 }])
  expect(submitted?.tierId).toBe('pro')
  expect(submitted?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
  expect(runCount).toBe(1)
  await expect(page).toHaveURL(/batch=batch-test/)
  await expect(page.getByRole('region', { name: '导入设置' })).toHaveCount(0)
  const overflow = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }))
  expect(overflow.width).toBeLessThanOrEqual(overflow.viewport)
  await page.screenshot({ path: `temp/membership-import-${process.env.MINA_UI_THEME ?? 'light'}.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('persisted batch can resume after a reload without creating another batch', async ({ page }) => {
  await setup(page)
  await page.route('**/api/admin/growth/membership-import/batches', route => route.fulfill({ json: { items: [batch] } }))
  await page.route('**/api/admin/growth/membership-import/batches/batch-test', route => route.fulfill({ json: { item: batch } }))
  await page.route('**/api/admin/growth/membership-import/batches/batch-test/run', route => route.fulfill({ json: { item: completed } }))
  await page.goto('/admin/membership-import?batch=batch-test')
  await expect(page.getByRole('progressbar', { name: '正在赠送…' })).toHaveAttribute('aria-valuenow', '0')
  await expect(page.getByRole('region', { name: '导入设置' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '赠送记录' }).getByRole('button', { current: true })).toHaveCount(1)
  await page.getByRole('button', { name: '继续执行', exact: true }).click()
  await expect(page.getByText('赠送已完成', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '新建赠送', exact: true }).click()
  await expect(page).not.toHaveURL(/batch=/)
  await expect(page.getByRole('region', { name: '导入设置' })).toBeVisible()
  await expect(page.getByRole('button', { name: '预览赠送结果', exact: true })).toBeDisabled()
})

test('operators cannot see or open the bulk grant page', async ({ page }) => {
  await setup(page, 'operator')
  let requests = 0
  await page.route('**/api/admin/growth/membership-import/**', route => { requests++; return route.fulfill({ json: {} }) })
  await page.goto('/admin/membership-import')
  await expect(page.getByText('需要管理员权限才能访问该页面。')).toBeVisible()
  await expect(page.getByRole('link', { name: '批量赠送会员', exact: true })).toHaveCount(0)
  expect(requests).toBe(0)
})

for (const locale of ['zh-Hans', 'en']) {
  test('compact import, expanded requirements and paginated results fit desktop and mobile in ' + locale, async ({ page }) => {
    await setup(page, 'admin', locale)
    const zh = locale === 'zh-Hans'
    const longName = '2026-' + '进阶课程学员名单-'.repeat(16) + '.xlsx'
    const rows = Array.from({ length: 51 }, (_, index) => ({
      rowNumber: index + 2, phone: index === 0 ? '+8613800138000' : '+8613900139000', months: 3,
      ...(index === 0 ? { userDisplayName: 'Long name '.repeat(25), issue: 'user_not_found' } : {}),
    }))
    await page.route('**/api/admin/growth/membership-import/inspect', route => route.fulfill({ json: { worksheets: ['学员', '其他'] } }))
    await page.route('**/api/admin/growth/membership-import/preview', route => route.fulfill({ json: { ...preview, readyRows: 50, rows } }))
    await page.goto('/admin/membership-import')
    const requirements = page.getByRole('button', { name: zh ? 'Excel 填写规范' : 'Workbook requirements', exact: true })
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await requirements.click()
      await expect(requirements).toHaveAttribute('aria-expanded', 'true')
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const bounds = await page.getByRole('region', { name: zh ? '导入设置' : 'Import settings' }).boundingBox()
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      await requirements.click()
    }
    await page.locator('input[type=file]').setInputFiles({ name: longName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('fixture') })
    await page.getByRole('combobox', { name: zh ? '赠送的会员等级' : 'Membership tier to grant' }).click()
    await page.getByRole('option', { name: '进阶会员' }).click()
    await page.getByRole('button', { name: zh ? '预览赠送结果' : 'Preview grants', exact: true }).click()
    await expect(page.getByRole('cell', { name: '51', exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: '52', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: zh ? '下一页' : 'Next', exact: true }).click()
    await expect(page.getByRole('cell', { name: '52', exact: true })).toBeVisible()
    await page.getByRole('radio', { name: zh ? '仅问题行' : 'Issues only', exact: true }).click()
    await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: zh ? '下一页' : 'Next', exact: true })).toHaveCount(0)
    for (const width of [1024, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const bounds = await page.locator('[data-slot=table-container]').boundingBox()
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
    }
    await page.screenshot({ path: 'temp/membership-import-mobile-' + locale + '-' + (process.env.MINA_UI_THEME ?? 'light') + '.png', fullPage: true })
  })
}
