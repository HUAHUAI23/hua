import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-13T00:00:00.000Z'
const user = { id: 'u', username: 'mina', displayName: 'Mina', email: 'a@example.test', createdAt: now, updatedAt: now, role: 'admin' }
async function setup(page: Page) {
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(value => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
}

for (const series of [false, true]) {
  test(`${series ? 'production series' : 'script'} rename preserves failed drafts, refreshes cards, and returns focus`, async ({ page }) => {
    await setup(page)
    let item = series
      ? { id: 'resource', accountId: 'account', name: '旧名称', isSeries: true, workflows: [], createdAt: now, updatedAt: now }
      : { id: 'resource', accountId: 'account', title: '旧名称', status: 'drafting', locale: 'zh-Hans', batchSize: 5, createdAt: now, updatedAt: now }
    const writes: unknown[] = []
    let fail = true
    const collection = series ? '/api/projects/overview' : '/api/scripts'
    const endpoint = series ? '/api/projects/resource' : '/api/scripts/resource'
    await page.route(url => url.pathname === collection, route => route.fulfill({ json: series ? { projects: [item], ungroupedWorkflows: [] } : { items: [item] } }))
    await page.route(url => url.pathname === endpoint, async route => {
      const input = route.request().postDataJSON()
      writes.push(input)
      if (fail) { fail = false; return route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY_ERROR', message: '稍后重试', locale: 'zh-Hans' } } }) }
      item = { ...item, ...input }
      return route.fulfill({ json: { item } })
    })
    await page.goto(`/src/test-harnesses/script-library/index.html${series ? '?series' : ''}`)
    const card = page.locator('article').first()
    await expect(card).toContainText('旧名称')
    await card.hover()
    const rename = card.getByRole('button', { name: '重命名', exact: true })
    await rename.click()
    const dialog = page.getByRole('dialog', { name: '重命名', exact: true })
    const input = dialog.getByRole('textbox', { name: '名称', exact: true })
    await expect(input).toHaveValue('旧名称')
    await input.fill('   ')
    await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await input.fill('  新名称  ')
    await input.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText('稍后重试')
    await expect(input).toHaveValue('  新名称  ')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(card).toContainText('新名称')
    await expect(rename).toBeFocused()
    expect(writes).toEqual([series ? { name: '新名称' } : { title: '新名称' }, series ? { name: '新名称' } : { title: '新名称' }])
    await rename.click()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(writes).toHaveLength(2)
    const header = page.locator('header').first()
    const create = header.getByRole('button', { name: series ? '新建剧集' : '新建剧本', exact: true })
    for (const button of series ? [create] : [create, header.getByRole('link', { name: '剧本方法库', exact: true })]) {
      await expect(button).toHaveCSS('height', '32px')
      await expect(button).toHaveCSS('border-radius', '6px')
      await expect(button).toHaveCSS('font-size', '14px')
    }
    await page.screenshot({ path: `/tmp/mina-${series ? 'series' : 'script'}-rename.png` })
  })
}

test('platform tasks show the custom key upstream in the list and detail', async ({ page }) => {
  await setup(page)
  await page.goto('/src/test-harnesses/admin-console/index.html?upstreams')
  const first = page.locator('tbody tr').nth(0)
  await expect(first).toContainText('蘑菇云')
  await expect(page.locator('tbody tr').nth(1)).toContainText('官方')
  await first.click()
  await expect(page.getByRole('dialog')).toContainText('蘑菇云')
})

test('Escape collapses the expanded script document', async ({ page }) => {
  await setup(page)
  await page.goto('/src/test-harnesses/editor/index.html?mode=writing&readonly')
  const expand = page.getByRole('button', { name: '展开文档', exact: true })
  await expand.click()
  await expect(page.getByRole('button', { name: '收起文档', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(expand).toBeVisible()
})
