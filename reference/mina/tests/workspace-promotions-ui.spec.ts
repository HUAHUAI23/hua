import { expect, test, type Page } from '@playwright/test'

const stamp = '2026-11-06T08:00:00.000Z'
const config = {
  modal: {
    enabled: false,
    destination: 'membership' as const,
    cooldown: '6h' as const,
    copy: { labelZhHans: '了解会员权益', labelEn: 'Explore membership' },
    images: { light: null, dark: null },
  },
  banner: {
    enabled: false,
    destination: 'credit_top_up' as const,
    cooldown: '6h' as const,
    copy: { labelZhHans: '立即充值', labelEn: 'Top up credits' },
  },
}
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function signIn(page: Page) {
  const user = { id: 'user-operator', username: 'operator', displayName: '运营小周', email: 'ops@example.test', createdAt: stamp, updatedAt: stamp, role: 'operator' }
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
}

test('promotion settings stay in view, crop at short heights and keep the previews in sync', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await signIn(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  let current = structuredClone(config)
  let revision = 1
  await page.route(url => url.pathname === '/api/admin/workspace-promotions', async route => {
    if (route.request().method() === 'PUT') {
      const input = route.request().postDataJSON()
      current = { modal: { ...input.modal, images: { light: null, dark: null } }, banner: input.banner }
      revision++
      return route.fulfill({ json: { item: { config: current, revision, imageUrls: { light: null, dark: null }, updatedAt: stamp } } })
    }
    return route.fulfill({ json: { item: { config: current, revision, imageUrls: { light: null, dark: null }, updatedAt: stamp } } })
  })
  await page.goto('/admin/workspace-promotions')
  await expect(page.getByRole('tab', { name: '弹窗' })).toBeVisible()
  const preview = page.getByRole('complementary', { name: '展示预览' })
  await expect(preview).toBeVisible()
  await expect(preview.getByText('了解会员权益')).toBeVisible()
  const darkImageCard = page.locator('section[aria-label="暗色模式"]')
  await darkImageCard.getByRole('button', { name: '选择图片' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'temp/workspace-promotions/admin-desktop.png', fullPage: true })

  const file = page.locator('input[type="file"]')
  await file.setInputFiles({ name: 'campaign.png', mimeType: 'image/png', buffer: pixel })
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('裁剪弹窗图片 · 暗色模式')).toBeVisible()
  const cropArea = dialog.getByRole('group', { name: '弹窗图片裁剪区域' })
  await expect(cropArea).toBeVisible()
  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 500 }]) {
    await page.setViewportSize(size)
    const box = await dialog.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width)
    expect(box!.y + box!.height).toBeLessThanOrEqual(size.height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.screenshot({ path: 'temp/workspace-promotions/crop-dialog.png' })
  await dialog.getByRole('button', { name: '取消' }).click()

  await page.getByRole('tab', { name: '横幅' }).click()
  await expect(preview.getByText('立即充值')).toBeVisible()
  await page.screenshot({ path: 'temp/workspace-promotions/banner-preview.png' })
  const labels = page.getByRole('tabpanel', { name: '横幅' }).getByRole('textbox')
  await expect(labels).toHaveCount(2)
  await labels.first().fill('充值有礼')
  await expect(preview.getByText('充值有礼')).toBeVisible()
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect.poll(() => current.banner.copy.labelZhHans).toBe('充值有礼')
  await expect(page.getByRole('button', { name: '保存设置' })).toBeDisabled()
  expect(errors).toEqual([])
})


test('workspace promotions fit their presentation ratio on short viewports', async ({ page }) => {
  await signIn(page)
  await page.route(url => url.pathname === '/api/workspace-promotions', route => route.fulfill({ json: { item: {
    revision: 1,
    modal: { enabled: true, destination: 'credit_top_up', cooldown: '6h', copy: { labelZhHans: '立即充值', labelEn: 'Top up credits' }, imageUrls: { light: '/api/workspace-promotions/modal-image?theme=light', dark: '/api/workspace-promotions/modal-image?theme=dark' } },
    banner: { enabled: true, destination: 'membership', cooldown: '3h', copy: { labelZhHans: '了解会员权益', labelEn: 'Explore membership' } },
  } } }))
  await page.route(url => url.pathname === '/api/workspace-promotions/modal-image', route => route.fulfill({ body: pixel, contentType: 'image/png' }))
  const sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 500 }]
  for (const [index, size] of sizes.entries()) {
    await page.setViewportSize(size)
    if (index === 0) await page.goto('/projects')
    else {
      await page.evaluate(() => {
        localStorage.setItem('mina.workspace-promotion:modal:user-operator:1', '0')
        localStorage.setItem('mina.workspace-promotion:banner:user-operator:1', '0')
      })
      await page.reload()
    }
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const modalAction = dialog.getByRole('button', { name: '立即充值' })
    await expect(modalAction).toBeVisible()
    await expect(modalAction).toHaveCSS('cursor', 'pointer')
    const imageUrl = await dialog.locator('img').first().getAttribute('src')
    expect(new URL(imageUrl!, 'http://127.0.0.1:3140').searchParams.get('theme'))
      .toBe(process.env.MINA_UI_THEME === 'dark' ? 'dark' : 'light')
    const bounds = await dialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(size.width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(size.height)
    const poster = dialog.locator('[class*="aspect-\[4/3\]"]').first()
    await expect(poster).toBeVisible()
    const posterBox = await poster.boundingBox()
    expect(posterBox).not.toBeNull()
    expect(Math.abs(posterBox!.width / posterBox!.height - 4 / 3)).toBeLessThan(0.02)
    if (size.width === 320) await page.screenshot({ path: 'temp/workspace-promotions/modal-mobile.png' })
    await dialog.getByRole('button', { name: '关闭推广' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('了解会员权益')).toBeVisible()
    const bannerAction = page.getByRole('button', { name: '了解会员权益' })
    await expect(bannerAction).toBeVisible()
    await expect(bannerAction).toHaveCSS('cursor', 'pointer')
    await expect(page.getByText('会员权益与积分充值，按需选择')).toHaveCount(0)
    if (size.width === 320) expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test('banner keeps a readable minimum width and wraps long campaign copy without overflowing', async ({ page }) => {
  await signIn(page)
  const longLabel = '创作会员限时专属福利现在加入即可解锁更多精彩功能与灵感工具'
  await page.route(url => url.pathname === '/api/workspace-promotions', route => route.fulfill({ json: { item: {
    revision: 2,
    modal: null,
    banner: { enabled: true, destination: 'membership', cooldown: '6h', copy: { labelZhHans: longLabel, labelEn: 'Explore membership' } },
  } } }))

  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 500 }]) {
    await page.setViewportSize(size)
    if (size.width === 1440) await page.goto('/projects')
    else await page.reload()

    const banner = page.locator('[data-slot="workspace-promotion-banner"]')
    const action = page.getByRole('button', { name: longLabel })
    await expect(action).toBeVisible()
    await expect(action).toHaveCSS('white-space', 'normal')
    await expect(action).toHaveCSS('cursor', 'pointer')

    const bannerBounds = await banner.boundingBox()
    const actionBounds = await action.boundingBox()
    expect(bannerBounds).not.toBeNull()
    expect(actionBounds).not.toBeNull()
    expect(bannerBounds!.width).toBeGreaterThanOrEqual(Math.min(280, size.width - 16))
    expect(bannerBounds!.width).toBeLessThanOrEqual(size.width - 16)
    expect(bannerBounds!.x).toBeGreaterThanOrEqual(8)
    expect(bannerBounds!.x + bannerBounds!.width).toBeLessThanOrEqual(size.width - 8)
    expect(actionBounds!.height).toBeGreaterThan(40)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})
