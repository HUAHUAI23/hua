import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const now = '2026-10-30T01:00:00.000Z'
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
const shots = 'temp/dark-theme'

async function setup(page: Page, { theme = 'dark' as string | null, account = user as Record<string, unknown> } = {}) {
  const session = { ...auth, user: account }
  await page.addInitScript(({ session, theme }) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(session))
    if (theme) localStorage.setItem('mina.theme', theme)
  }, { session, theme })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [], total: 0 } }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: session }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: account } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: false, smsRegistrationEnabled: false } }))
  await page.setViewportSize({ width: 1440, height: 900 })
}

const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor)

test('a stored dark choice is on the page before the app renders', async ({ page }) => {
  await setup(page)
  await page.goto('/account/settings')
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  expect(await background(page)).toBe('rgb(25, 25, 24)')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#191918')
})

test('the account theme wins over the device and is saved with the preferences', async ({ page }) => {
  await setup(page, { theme: 'light', account: { ...user, preferredTheme: 'dark' } })
  let saved: unknown
  await page.route('**/api/account/preferences', async route => {
    saved = route.request().postDataJSON()
    await route.fulfill({ json: { user: { ...user, preferredLocale: 'zh-Hans', preferredTheme: 'light', updatedAt: '2026-10-30T02:00:00.000Z' } } })
  })
  await page.goto('/account/settings')
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)

  await page.getByRole('combobox', { name: '界面主题' }).click()
  await page.getByRole('option', { name: '浅色' }).click()
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect.poll(() => saved).toEqual({ preferredLocale: 'zh-Hans', preferredTheme: 'light' })
  expect(await background(page)).toBe('rgb(255, 255, 255)')
})

test('a selected segment rises above its track in dark', async ({ page }) => {
  await setup(page)
  await page.goto('/account/billing')
  const segment = page.locator('[data-state="on"]').first()
  await segment.waitFor()
  const [own, track] = await segment.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el.parentElement!).backgroundColor])
  expect(own).toBe('rgb(49, 48, 46)')
  expect(track).toBe('rgb(38, 37, 36)')
})

const pages = [
  '/', '/projects', '/canvas', '/script', '/script/methods', '/studio', '/chat', '/assets', '/market',
  '/account/settings', '/account/profile', '/account/billing', '/account/storage', '/account/membership', '/account/ai-credentials',
  '/admin/users', '/admin/growth', '/admin/tasks', '/admin/ai-services', '/admin/knowledge', '/admin/user-activity', '/admin/pricing',
]

for (const path of pages) test(`dark screenshot ${path}`, async ({ page }) => {
  await setup(page)
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await page.screenshot({ path: `${shots}/page${path === '/' ? '-home' : path.replaceAll('/', '-')}.png` })
})

const harnesses = ['canvas-runtime', 'editor', 'studio-workbench', 'admin-console', 'text-assets', 'episode-production', 'knowledge', 'model-switcher', 'script-library', 'planning', 'ai-review', 'settings-controls', 'recovery', 'studio-import', 'media-viewer']

for (const harness of harnesses) test(`dark screenshot harness ${harness}`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/src/test-harnesses/${harness}/index.html`)
  // The harnesses have no theme provider; the class is what the app would set.
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/harness-${harness}.png` })
})

for (const path of ['/login', '/community']) test(`dark screenshot signed out ${path}`, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.theme', 'dark'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ status: 401, json: {} }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: false, smsRegistrationEnabled: false } }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${shots}/signed-out${path.replaceAll('/', '-')}.png` })
})

test('dark screenshot of a populated canvas', async ({ page }) => {
  const at = '2026-10-21T00:00:00.000Z'
  const nodes = [
    { id: 'section', type: 'node_group', position: { x: 100, y: 100 }, width: 760, height: 500,
      data: { nodeType: 'node_group', title: '资产', config: { section: { episodeId: 'episode', kind: 'episode_assets' } } } },
    { id: 'flow', type: 'flow_group', parentId: 'section', extent: 'parent', position: { x: 40, y: 70 }, width: 420, height: 320,
      data: { nodeType: 'flow_group', title: '角色', config: { assetIds: ['asset'] } } },
    { id: 'empty', type: 'image_generation', parentId: 'flow', extent: 'parent', position: { x: 40, y: 70 },
      data: { nodeType: 'image_generation', title: '未生成', mediaSlots: {}, config: {
        task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: '', params: {}, media: {} } } } },
    { id: 'outside', type: 'text', position: { x: 920, y: 200 }, width: 280, height: 180,
      data: { nodeType: 'text', title: '组外内容', config: { text: '暗色画布上的文本节点' } } },
  ]
  const edges = [{ id: 'edge', type: 'media', source: 'outside', target: 'empty', data: {} }]
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    if (new URL(route.request().url()).pathname === '/api/workflows/runtime-workflow') return route.fulfill({ json: {
      item: { id: 'runtime-workflow', accountId: 'account', name: 'Canvas', version: 1, nodes, edges, createdAt: at, updatedAt: at },
      viewerRole: 'owner', nodeRuntime: [],
    } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
  await expect(page.getByRole('application')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await page.keyboard.press('Shift+F')
  await page.locator('.react-flow__node[data-id="outside"]').click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${shots}/canvas-populated.png` })
})

test('the brand reads in the dark theme, and the tab strip takes the dark chrome colour', async ({ page }) => {
  await setup(page)
  await page.goto('/projects')
  await expect(page.locator('[data-slot="brand-wordmark"]').first()).toHaveCSS('color', 'rgb(246, 245, 244)')
  // There is no favicon: the tab shows the browser's own icon, so only the chrome colour carries the theme.
  await expect(page.locator('link[rel~="icon"]')).toHaveCount(0)
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#191918')
  await page.locator('aside').first().screenshot({ path: `${shots}/brand-sidebar.png` })
})

const mediaNow = '2026-10-30T00:00:00.000Z'
const mediaObjects = ['image', 'video', 'audio', 'missing'].map(kind => ({
  id: kind, kind: kind === 'missing' ? 'image' : kind, displayName: `${kind}.media`, storageKey: `${kind}.media`, status: 'ready', lifecycleState: 'live',
  origin: 'user_upload', purpose: 'asset_library', byteSize: 1024, createdAt: mediaNow,
}))
const libraryAssets = mediaObjects.map(object => ({
  id: `asset-${object.id}`, accountId: 'account', mediaObjectId: object.id, displayName: object.displayName, status: 'active',
  sourceType: 'local_upload', sourceRef: {}, tags: [], usageCount: 0, createdAt: mediaNow, updatedAt: mediaNow,
  mediaObject: { ...object, accountId: 'account', bucket: 'test', url: `mina://media/${object.id}`, retention: 'library', updatedAt: mediaNow },
}))

async function serveMedia(page: Page) {
  await page.route(url => url.pathname.startsWith('/api/') && url.pathname.endsWith('/content'), async route => {
    const url = route.request().url()
    if (url.includes('/missing/')) return route.fulfill({ status: 404 })
    const video = url.includes('/video/'), audio = url.includes('/audio/')
    return route.fulfill({ contentType: video ? 'video/webm' : audio ? 'audio/wav' : 'image/webp',
      body: await readFile(video ? 'tests/fixtures/media-preview.webm' : audio ? 'tests/fixtures/media-preview.wav' : 'apps/web/public/images/mina-cinematic-wall.webp') })
  })
}

test('dark media thumbnails, their unavailable fallback and the empty library', async ({ page }) => {
  await setup(page)
  await page.route(/\/api\/assets(?:\?.*)?$/, route => route.fulfill({ json: { folders: [], items: libraryAssets } }))
  await serveMedia(page)
  await page.goto('/assets')
  await expect(page.getByRole('button', { name: 'missing.media 的预览', exact: true })).toBeVisible()
  await expect.poll(() => page.locator('main img').evaluateAll(images => images.filter(image => (image as HTMLImageElement).naturalWidth > 0).length)).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${shots}/media-library.png` })

  await page.route(/\/api\/assets(?:\?.*)?$/, route => route.fulfill({ json: { folders: [], items: [] } }))
  await page.goto('/assets')
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${shots}/media-library-empty.png` })
})

test('dark storage thumbnails', async ({ page }) => {
  await setup(page)
  const usage = { byKind: [], byPurpose: [], graceDays: 7, objectCount: 4, pendingPurgeBytes: 0, pendingPurgeObjectCount: 0, planName: 'Standard', purgeAfterDays: 30,
    quotaBytes: 1073741824, quotaSource: 'platform', baseQuotaBytes: 1073741824, trashBytes: 0, trashObjectCount: 0, usedBytes: 4096 }
  await page.route(/\/api\/account\/storage(?:\?.*)?$/, route => route.fulfill({ json: { item: usage } }))
  await page.route(/\/storage\/objects(?:\?.*)?$/, route => route.fulfill({ json: { items: mediaObjects, limit: 24, offset: 0, totalBytes: 4096, totalCount: 4 } }))
  await serveMedia(page)
  await page.goto('/account/storage')
  await expect(page.getByRole('button', { name: 'image.media 的预览', exact: true }).locator('img')).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${shots}/storage-thumbnails.png`, fullPage: true })
})

test('a document stage hides the episode canvas behind it completely', async ({ page }) => {
  const at = '2026-10-31T00:00:00.000Z'
  // Media nodes across the top of the canvas, right where the transparent nav row sits.
  const nodes = [0, 1, 2, 3].map(index => ({ id: `node-${index}`, type: 'image_generation', position: { x: index * 320, y: 0 },
    data: { nodeType: 'image_generation', title: `镜头 ${index + 1}`, mediaSlots: {}, config: {
      task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: '', params: {}, media: {} } } } }))
  await page.addInitScript(() => { localStorage.setItem('mina.locale', 'zh-Hans'); document.documentElement.classList.add('dark') })
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    if (new URL(route.request().url()).pathname === '/api/workflows/runtime-workflow') return route.fulfill({ json: {
      item: { id: 'runtime-workflow', accountId: 'account', name: 'Canvas', version: 1, nodes, edges: [], createdAt: at, updatedAt: at },
      viewerRole: 'owner', nodeRuntime: [],
    } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html?documentStage')
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await expect(page.locator('.react-flow__node')).toHaveCount(4, { timeout: 20_000 })
  // React Flow writes `visibility: visible` on each node, so the layer has to hide them another way.
  await expect(page.locator('.react-flow__node').first()).toHaveCSS('visibility', 'visible')
  const shown = await page.locator('.react-flow__node').evaluateAll(nodes => nodes.filter(node => {
    let opacity = 1
    for (let element: Element | null = node; element; element = element.parentElement) opacity *= Number(getComputedStyle(element).opacity)
    return opacity > 0
  }).length)
  expect(shown).toBe(0)
  // And nothing behind the nav row can be reached.
  const box = (await page.locator('.react-flow__node').first().boundingBox())!
  const hit = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest('.react-flow__node')), [box.x + box.width / 2, box.y + 10])
  expect(hit).toBe(false)
  await expect(page.getByRole('application')).toHaveCount(0)
  await page.screenshot({ path: `${shots}/document-stage-hides-canvas.png` })
})
