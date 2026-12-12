import { crc32, deflateSync } from 'node:zlib'
import { test, expect, type Page } from '@playwright/test'

const stamp = '2026-10-20T08:00:00.000Z'
const user = { id: 'user-lin', username: 'lin', displayName: '林一', email: 'lin@example.test', createdAt: stamp, updatedAt: stamp, role: 'admin' }
const shots = process.env.COMMUNITY_SHOTS_DIR

/** A poster-shaped PNG with a dark square where the code would be: something real to drag and cut. */
function poster(width = 600, height = 900): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inCode = x > 150 && x < 450 && y > 400 && y < 700 && ((x >> 4) + (y >> 4)) % 2 === 0
      raw.fill(inCode ? 20 : 235, y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const code = poster(240, 240)

const url = (route: { request(): { url(): string } }) => new URL(route.request().url()).pathname

async function signIn(page: Page, extra: Record<string, unknown> = {}) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(auth => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: {
    byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, marketEnabled: true, communityVisible: true, revision: 0, source: 'env', growthEnabled: false, ...extra,
  } } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
}

async function publicCommunity(page: Page, channels: unknown[]) {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route(url => url.pathname === '/api/community', route => route.fulfill({ json: { item: { channels } } }))
  await page.route(url => url.pathname.startsWith('/api/community/channels/'), route => route.fulfill({ body: code, contentType: 'image/png' }))
}
const shown = [
  { kind: 'wechat_group', handle: '', expired: false, imageUrl: '/api/community/channels/wechat_group/image?v=qr1' },
  { kind: 'douyin', handle: '71902733929', expired: false, imageUrl: '/api/community/channels/douyin/image?v=qr2' },
]

test('the sidebar groups the market with the community, which opens in a new tab', async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/assets')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav.getByText('发现')).toBeVisible()
  await expect(nav.getByRole('link', { name: '创意市场' })).toHaveAttribute('href', '/market')
  const community = nav.getByRole('link', { name: '社区' })
  await expect(community).toHaveAttribute('href', '/community')
  await expect(community).toHaveAttribute('target', '_blank')
  if (shots) await nav.screenshot({ path: `${shots}/sidebar.png` })
})

test('without a code to show, the sidebar leaves the community out', async ({ page }) => {
  await signIn(page, { communityVisible: false, marketEnabled: false })
  await page.goto('/assets')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav.getByRole('link', { name: '资产库' })).toBeVisible()
  await expect(nav.getByText('发现')).toHaveCount(0)
})

test('anyone can open the community page and copy the Douyin ID', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await publicCommunity(page, shown)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/community')
  await expect(page).toHaveURL(/\/community$/)
  await expect(page.getByRole('heading', { name: '和创作者一起，把故事拍出来' })).toBeVisible()
  await expect(page.getByRole('img', { name: '微信交流群二维码' })).toBeVisible()
  await expect(page.getByRole('img', { name: '抖音二维码' })).toBeVisible()
  await expect(page.getByText('71902733929')).toBeVisible()
  await page.getByRole('button', { name: '复制' }).click()
  await expect(page.getByText('已复制抖音号')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('71902733929')
  const download = page.waitForEvent('download')
  await page.getByRole('article', { name: '微信交流群' }).getByRole('button', { name: '保存图片' }).click()
  expect((await download).suggestedFilename()).toBe('mina-wechat.png')
  if (shots) await page.screenshot({ path: `${shots}/community-desktop.png`, fullPage: true })
})

test('an expired code is announced instead of shown, and a phone gets one column', async ({ page }) => {
  await publicCommunity(page, [{ ...shown[0], expired: true, imageUrl: null }, shown[1]])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/community')
  await expect(page.getByText('二维码已过期，正在更新，请稍后再来')).toBeVisible()
  await expect(page.getByRole('img', { name: '微信交流群二维码' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  if (shots) await page.screenshot({ path: `${shots}/community-mobile-expired.png`, fullPage: true })
})

test('with nothing to show, the page says the community is on its way', async ({ page }) => {
  await publicCommunity(page, [])
  await page.goto('/community')
  await expect(page.getByText('社区入口正在准备中')).toBeVisible()
})

test('an administrator uploads a poster, cuts the code out and saves it with the revision', async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const empty = (kind: string) => ({ kind, enabled: false, handle: '', image: null, validity: kind === 'wechat_group' ? { kind: 'days', days: 7 } : { kind: 'forever' }, validUntil: null, expired: false, qrUrl: null })
  let saved: { channels: Array<{ kind: string; enabled: boolean; handle: string; image: { qrMediaObjectId: string; sourceMediaObjectId: string; crop: { size: number } } | null }>; expectedRevision: number } | undefined
  const uploads: string[] = []
  await page.route(url => url.pathname === '/api/admin/community', route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { item: { channels: [empty('wechat_group'), empty('douyin')], revision: 3, updatedAt: stamp } } })
    }
    return route.fulfill({ json: { item: { channels: [empty('wechat_group'), empty('douyin')], revision: 2, updatedAt: stamp } } })
  })
  await page.route(url => url.pathname === '/api/media-objects', route => {
    const id = `media-${uploads.length + 1}`
    uploads.push(id)
    return route.fulfill({ json: { item: { id, accountId: 'account', kind: 'image', status: 'ready', bucket: 'media', storageKey: `media/${id}`, url: `mina://media/${id}`, byteSize: 1024, origin: 'user_upload', purpose: 'public_library', retention: 'library', createdAt: stamp, updatedAt: stamp } } })
  })
  await page.goto('/admin/community')
  await expect(page.getByRole('navigation', { name: '管理后台' }).getByRole('link', { name: '社区' })).toBeVisible()
  // A channel's card is the section its heading names.
  const card = (name: string) => page.getByRole('heading', { name, exact: true }).locator('xpath=ancestor::section[1]')
  const wechat = card('微信交流群')
  await expect(wechat.getByRole('switch')).toBeDisabled()
  if (shots) await page.screenshot({ path: `${shots}/admin-empty.png`, fullPage: true })

  const chooser = page.waitForEvent('filechooser')
  await wechat.getByRole('button', { name: '上传二维码图片' }).first().click()
  await (await chooser).setFiles({ name: 'poster.png', mimeType: 'image/png', buffer: poster() })
  const dialog = page.getByRole('dialog', { name: '截取二维码' })
  await expect(dialog).toBeVisible()
  const area = dialog.getByRole('group', { name: '截取区域' })
  await expect(area.locator('img')).toBeVisible()
  // Drag the code up into the frame, then zoom in a step.
  const box = (await area.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 60, { steps: 6 })
  await page.mouse.up()
  await dialog.getByRole('button', { name: '放大' }).click()
  if (shots) await page.screenshot({ path: `${shots}/admin-crop.png` })
  await dialog.getByRole('button', { name: '使用这张' }).click()
  await expect(dialog).toHaveCount(0)

  await expect(wechat.getByRole('img', { name: '微信交流群二维码' })).toBeVisible()
  await expect(wechat.getByRole('switch')).toBeChecked()
  await expect(page.getByText('有未保存的修改')).toBeVisible()
  const douyin = card('抖音')
  await douyin.getByRole('textbox', { name: '抖音号' }).fill('71902733929')
  await wechat.getByRole('radio', { name: '30 天' }).click()
  if (shots) await page.screenshot({ path: `${shots}/admin-pending.png`, fullPage: true })

  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved?.expectedRevision).toBe(2)
  const savedWechat = saved!.channels.find(channel => channel.kind === 'wechat_group')!
  expect(savedWechat.enabled).toBe(true)
  expect(savedWechat.image).toMatchObject({ sourceMediaObjectId: 'media-1', qrMediaObjectId: 'media-2' })
  expect(savedWechat.image!.crop.size).toBeLessThan(600)
  expect(saved!.channels.find(channel => channel.kind === 'douyin')).toMatchObject({ handle: '71902733929', image: null, enabled: false })
  await expect(page.getByText('已保存，社区页已更新')).toBeVisible()
})

test('the administration page and the cut dialog fit a phone', async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const channel = (kind: string) => ({ kind, enabled: true, handle: kind === 'douyin' ? '71902733929' : '', validity: kind === 'wechat_group' ? { kind: 'days', days: 7 } : { kind: 'forever' },
    image: { qr: { mediaObjectId: `${kind}-qr`, ownerAccountId: 'a' }, source: { mediaObjectId: `${kind}-src`, ownerAccountId: 'a' }, crop: { x: 150, y: 400, size: 300 }, updatedAt: new Date(Date.now() - 6 * 86_400_000).toISOString() },
    validUntil: null, expired: false, qrUrl: `/api/admin/community/channels/${kind}/qr?v=${kind}-qr` })
  await page.route(url => url.pathname === '/api/admin/community', route => route.fulfill({ json: { item: { channels: [channel('wechat_group'), channel('douyin')], revision: 5, updatedAt: stamp } } }))
  await page.route(url => url.pathname.startsWith('/api/community/channels/'), route => route.fulfill({ body: code, contentType: 'image/png' }))
  await page.route(url => url.pathname.startsWith('/api/admin/community/channels/'), route => route.fulfill({ body: url(route).endsWith('/qr') ? code : poster(), contentType: 'image/png' }))
  await page.goto('/admin/community')
  // Six days into a seven-day code: the page warns.
  await expect(page.getByText('快到期了，请更换新的二维码。')).toBeVisible()
  // Saved codes load through the API, whoever uploaded them.
  await expect(page.getByRole('img', { name: '微信交流群二维码' })).toBeVisible()
  expect(await page.getByRole('img', { name: '微信交流群二维码' }).evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  if (shots) await page.screenshot({ path: `${shots}/admin-mobile.png`, fullPage: true })
  await page.getByRole('heading', { name: '微信交流群', exact: true }).locator('xpath=ancestor::section[1]').getByRole('button', { name: '调整截取' }).click()
  const dialog = page.getByRole('dialog', { name: '截取二维码' })
  await expect(dialog.getByRole('group', { name: '截取区域' }).locator('img')).toBeVisible()
  const box = (await dialog.boundingBox())!
  expect(box.width).toBeLessThanOrEqual(390)
  if (shots) await page.screenshot({ path: `${shots}/admin-crop-mobile.png` })
})

test('a screenshot pasted over a channel, or dropped onto it, opens the cut for that channel', async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const empty = (kind: string) => ({ kind, enabled: false, handle: '', image: null, validity: { kind: 'forever' }, validUntil: null, expired: false, qrUrl: null })
  await page.route(url => url.pathname === '/api/admin/community', route => route.fulfill({ json: { item: { channels: [empty('wechat_group'), empty('douyin')], revision: 1, updatedAt: stamp } } }))
  await page.goto('/admin/community')
  const card = (name: string) => page.getByRole('heading', { name, exact: true }).locator('xpath=ancestor::section[1]')
  const bytes = [...poster()]
  const dialog = page.getByRole('dialog', { name: '截取二维码' })

  // Pasting text into a field stays text.
  const handle = card('抖音').getByRole('textbox', { name: '抖音号' })
  await handle.focus()
  await page.evaluate(() => {
    const data = new DataTransfer(); data.setData('text/plain', '71902733929')
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  })
  await expect(dialog).toHaveCount(0)

  // A pasted image goes to the channel under the pointer.
  await card('抖音').hover()
  await page.evaluate(bytes => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }))
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }))
  }, bytes)
  await expect(dialog.getByRole('group', { name: '截取区域' }).locator('img')).toBeVisible()
  await dialog.getByRole('button', { name: '使用这张' }).click()
  await expect(card('抖音').getByRole('img', { name: '抖音二维码' })).toBeVisible()
  await expect(card('微信交流群').getByRole('img', { name: '微信交流群二维码' })).toHaveCount(0)

  // An image dropped onto a channel's code row.
  const transfer = await page.evaluateHandle(bytes => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(bytes)], 'poster.png', { type: 'image/png' }))
    return data
  }, bytes)
  const row = card('微信交流群').getByRole('button', { name: '上传二维码图片' }).first().locator('xpath=ancestor::div[contains(@class, "grid")][1]')
  await row.dispatchEvent('dragover', { dataTransfer: transfer })
  await row.dispatchEvent('drop', { dataTransfer: transfer })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '使用这张' }).click()
  await expect(card('微信交流群').getByRole('img', { name: '微信交流群二维码' })).toBeVisible()
})
