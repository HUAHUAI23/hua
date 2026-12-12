import { expect, test, type Page } from '@playwright/test'

async function setup(page: Page, locale = 'zh-Hans') {
  const version = await (await page.request.get('/version.json')).json() as { version: string }
  expect(version.version).toMatch(/^[a-f0-9-]{36}$/)
  let remote: unknown = version
  let checks = 0
  await page.addInitScript(locale => localStorage.setItem('mina.locale', locale), locale)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/version.json', route => { checks++; return route.fulfill({ json: remote }) })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('/login')
  await expect.poll(() => checks).toBeGreaterThan(0)
  return { current: version, setRemote: (next: unknown) => { remote = next }, checks: () => checks }
}

const checkOnFocus = async (page: Page) => {
  const checked = page.waitForResponse(response => new URL(response.url()).pathname === '/version.json')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await checked
}

test('a new release stays in a bottom snackbar until the user refreshes or chooses later', async ({ page }) => {
  const release = await setup(page)
  const notice = page.getByRole('status', { name: '版本更新提醒' })
  await expect(notice).toHaveCount(0)
  await page.evaluate(() => sessionStorage.setItem('update-draft', '草稿仍在'))
  release.setRemote({ version: 'next-release' })
  await checkOnFocus(page)
  await expect(notice.getByText('新版本已就绪', { exact: true })).toBeVisible()
  await expect(notice.getByText('刷新后即可使用。请先保存正在编辑的内容。')).toBeVisible()
  const box = await notice.boundingBox()
  expect(box!.y).toBeGreaterThan(960 / 2)
  expect(box!.x).toBeGreaterThan(1440 / 2)
  expect(box!.x + box!.width).toBeLessThanOrEqual(1440)
  await page.screenshot({ path: 'temp/app-update/snackbar-desktop.png' })
  await notice.getByRole('button', { name: '稍后', exact: true }).click()
  await expect(notice).toHaveCount(0)
  await checkOnFocus(page)
  await expect(notice).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('update-draft'))).toBe('草稿仍在')

  // Another release is eligible even while the previous reminder was deferred.
  release.setRemote({ version: 'another-release' })
  await checkOnFocus(page)
  await expect(notice).toBeVisible()
  release.setRemote(release.current)
  await Promise.all([page.waitForEvent('load'), notice.getByRole('button', { name: '刷新更新' }).click()])
  await expect(notice).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('update-draft'))).toBe('草稿仍在')
})

test('version polling works on mobile and a cancelled unsaved-changes prompt keeps the page open', async ({ page }) => {
  await page.clock.install()
  const release = await setup(page, 'en')
  await page.setViewportSize({ width: 390, height: 844 })
  const notice = page.getByRole('status', { name: 'App update notification' })
  release.setRemote({ version: 'next-release' })
  await page.clock.fastForward(120_000)
  await expect(notice.getByText('A new version is ready', { exact: true })).toBeVisible()
  const bounds = await notice.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: 'temp/app-update/snackbar-mobile-en.png' })
  await page.evaluate(() => {
    document.body.dataset.unsavedDraft = 'keep-this-edit'
    window.addEventListener('beforeunload', event => { event.preventDefault(); event.returnValue = '' })
  })
  const dialog = page.waitForEvent('dialog')
  const click = notice.getByRole('button', { name: 'Refresh to update' }).click()
  const warning = await dialog
  expect(warning.type()).toBe('beforeunload')
  await warning.dismiss()
  await click
  expect(await page.evaluate(() => document.body.dataset.unsavedDraft)).toBe('keep-this-edit')
  await expect(notice).toBeVisible()
})

test('invalid responses and network failures never claim an update, and a missing chunk asks before reloading', async ({ page }) => {
  const release = await setup(page)
  const notice = page.getByRole('status', { name: '版本更新提醒' })
  for (const remote of [{}, { version: '' }, { version: 42 }]) {
    release.setRemote(remote)
    await checkOnFocus(page)
    await expect(notice).toHaveCount(0)
  }
  await page.route('**/version.json', route => route.abort())
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(notice).toHaveCount(0)
  const documentRequests: string[] = []
  page.on('request', request => { if (request.isNavigationRequest()) documentRequests.push(request.url()) })
  await page.evaluate(() => window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })))
  await expect(notice.getByText('页面资源未能加载', { exact: true })).toBeVisible()
  await expect(notice.getByRole('button', { name: '刷新重试' })).toBeVisible()
  expect(documentRequests).toEqual([])
})
