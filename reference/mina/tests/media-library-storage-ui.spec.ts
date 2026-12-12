import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const now = '2026-09-22T00:00:00.000Z'
const user = { id: 'owner', username: 'creator', displayName: 'Creator', email: 'creator@example.test', role: 'admin', createdAt: now, updatedAt: now }
const summary = { ...user, accountId: 'account', accountCreditBalance: 0, accountRiskStatus: 'normal', accountStatus: 'active', riskStatus: 'normal', sessionCount: 1, status: 'active' }
const usage = { byKind: [], byPurpose: [], graceDays: 7, objectCount: 3, pendingPurgeBytes: 0, pendingPurgeObjectCount: 0, planName: 'Standard', purgeAfterDays: 30, quotaBytes: 1073741824, quotaSource: 'platform', baseQuotaBytes: 1073741824, overageGraceDays: 30, trashBytes: 0, trashObjectCount: 0, usedBytes: 4096 }
const objects = ['image', 'video', 'audio'].map(kind => ({
  id: kind, kind, displayName: `${kind}.media`, storageKey: `${kind}.media`, status: 'ready', lifecycleState: 'live',
  origin: 'user_upload', purpose: 'asset_library', byteSize: 1024, createdAt: now,
}))
const assets = objects.map(object => ({
  id: `asset-${object.id}`, accountId: 'account', mediaObjectId: object.id, displayName: object.displayName, status: 'active',
  sourceType: 'local_upload', sourceRef: {}, tags: [], usageCount: 0, createdAt: now, updatedAt: now,
  mediaObject: { ...object, accountId: 'account', bucket: 'test', url: `mina://media/${object.id}`, retention: 'library', updatedAt: now },
}))

async function setup(page: Page) {
  const auth = { user, session: { id: 'session', userId: user.id, token: 'a'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' } }
  await page.addInitScript(auth => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route(/\/api\/assets(?:\?.*)?$/, route => route.fulfill({ json: { folders: [], items: assets } }))
  await page.route(/\/api\/account\/storage(?:\?.*)?$/, route => route.fulfill({ json: { item: usage } }))
  await page.route('**/api/admin/users/owner', route => route.fulfill({ json: { item: { user: summary, authEvents: [], ipUsage: [], sessions: [] } } }))
  await page.route('**/api/admin/users/owner/storage', route => route.fulfill({ json: { item: { ...usage, accountId: 'account', defaultQuotaBytes: usage.quotaBytes, deletedBytes: 0, quotaSource: 'platform', user: summary } } }))
  await page.route(/\/storage\/objects(?:\?.*)?$/, route => route.fulfill({ json: { items: [...objects, { ...objects[0], id: 'purged', displayName: 'purged.media', storageKey: 'purged.media', status: 'deleted', lifecycleState: 'purged' }], limit: 24, offset: 0, totalBytes: 4096, totalCount: 4 } }))
  await page.route(url => url.pathname.startsWith('/api/') && url.pathname.endsWith('/content'), async route => {
    const video = route.request().url().includes('/video/')
    const audio = route.request().url().includes('/audio/')
    return route.fulfill({ contentType: video ? 'video/webm' : audio ? 'audio/wav' : 'image/webp', body: await readFile(video ? 'tests/fixtures/media-preview.webm' : audio ? 'tests/fixtures/media-preview.wav' : 'apps/web/public/images/mina-cinematic-wall.webp') })
  })
}

test('global asset cards open fullscreen images and playable videos without starting a drag', async ({ page }) => {
  await setup(page)
  await page.goto('/assets')
  const trigger = page.getByRole('button', { name: 'image.media 的预览', exact: true })
  await trigger.hover()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'image.media', exact: true })
  await expect(dialog.getByRole('img')).toBeVisible()
  await expect.poll(() => dialog.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(100)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(dialog).toHaveCSS('width', `${width}px`)
    await expect(dialog).toHaveCSS('height', '844px')
    await page.screenshot({ path: `test-results/assets-fullscreen-${width}.png` })
  }
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.getByRole('button', { name: 'video.media 的预览', exact: true }).click()
  const video = page.getByRole('dialog').locator('video')
  await expect.poll(() => video.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0)
  await expect.poll(() => video.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)
  await page.getByRole('button', { name: '关闭媒体查看器', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'audio.media 的预览', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog').locator('audio').evaluate((audio: HTMLAudioElement) => audio.duration)).toBe(2)
  await page.keyboard.press('Escape')
})

test('missing asset media shows an unavailable state and can be closed', async ({ page }) => {
  await setup(page)
  await page.route('**/api/media-objects/image/content*', route => route.fulfill({ status: 404 }))
  await page.goto('/assets')
  await page.getByRole('button', { name: 'image.media 的预览', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('预览不可用')
  await page.keyboard.press('Escape')
})

for (const admin of [false, true]) test(`storage shows thumbnails and opens an authorized preview: admin=${admin}`, async ({ page }) => {
  await setup(page)
  await page.goto(admin ? '/admin/storage?userId=owner' : '/account/storage')
  if (!admin) await expect(page.getByRole('textbox', { name: '搜索', exact: true })).toHaveAttribute('placeholder', '搜索存储文件')
  const trigger = page.getByRole('button', { name: 'image.media 的预览', exact: true })
  await expect(trigger.locator('img')).toBeVisible()
  await expect(trigger.locator('img')).toHaveAttribute('src', new RegExp(admin ? '/api/admin/users/owner/storage/objects/image/content' : '/api/account/storage/objects/image/content'))
  await expect(page.getByRole('button', { name: 'purged.media 的预览', exact: true })).toBeDisabled()
  await trigger.click()
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.screenshot({ path: `test-results/storage-previews-${admin}.png`, fullPage: true })
  if (!admin) {
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const content = page.getByRole('tabpanel')
    const search = page.getByRole('textbox', { name: '搜索', exact: true })
    await expect(content).toBeVisible()
    const contentBounds = await content.boundingBox()
    const searchBounds = await search.boundingBox()
    expect(contentBounds!.x).toBeGreaterThanOrEqual(0)
    expect(contentBounds!.x + contentBounds!.width).toBeLessThanOrEqual(390)
    expect(contentBounds!.y).toBeGreaterThanOrEqual(searchBounds!.y + searchBounds!.height)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: 'test-results/storage-previews-mobile.png', fullPage: true })
  }
})

for (const kind of ['image', 'video', 'audio']) test(`media upload creates and retains custom tags: ${kind}`, async ({ page }, testInfo) => {
  await setup(page)
  let tags: Record<string, unknown>[] = []
  let upload = ''
  let finishTag: (() => void) | undefined
  const tagCreated = new Promise<void>(resolve => { finishTag = resolve })
  await page.route('**/api/assets/tags', async route => {
    if (route.request().method() === 'POST') {
      await tagCreated
      const tag = { id: 'custom', accountId: 'account', name: route.request().postDataJSON().name, slug: 'custom', source: 'custom', sortOrder: 0, usageCount: 0, createdAt: now, updatedAt: now }
      tags = [...tags, tag]
      return route.fulfill({ json: { item: tag } })
    }
    return route.fulfill({ json: { items: tags } })
  })
  await page.route('**/api/assets/upload', route => {
    upload = route.request().postData() ?? ''
    return route.fulfill({ status: 201, json: { item: { ...assets[0], tags } } })
  })
  await page.goto('/assets')
  await page.getByRole('button', { name: '上传', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '上传', exact: true })
  const description = dialog.getByRole('textbox', { name: '描述', exact: true })
  await expect(description).toBeVisible()
  const style = await description.evaluate(element => ({ height: getComputedStyle(element).height, background: getComputedStyle(element).backgroundColor }))
  expect(style.height).toBe('96px')
  expect(style.background).not.toBe(await dialog.evaluate(element => getComputedStyle(element).backgroundColor))
  await description.fill('在这里记录素材用途')
  await dialog.locator('input[type=file]').setInputFiles({ name: `reference.${kind}`, mimeType: `${kind}/${kind === 'image' ? 'png' : kind === 'video' ? 'webm' : 'wav'}`, buffer: Buffer.from('test-media') })
  await dialog.getByRole('textbox', { name: '自定义标签' }).fill('电影参考')
  await dialog.getByRole('button', { name: '添加标签', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '上传', exact: true })).toBeDisabled()
  finishTag!()
  await expect(dialog.getByRole('button', { name: '电影参考', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 390, height: 667 })
  await expect(dialog.getByRole('button', { name: '上传', exact: true })).toBeInViewport()
  const bounds = (await dialog.boundingBox())!
  expect(bounds.y).toBeGreaterThanOrEqual(0)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(667)
  await page.screenshot({ path: testInfo.outputPath(`upload-${kind}-mobile.png`) })
  await dialog.getByRole('button', { name: '上传', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(upload).toContain('custom')
  expect(upload).toContain('在这里记录素材用途')
})
