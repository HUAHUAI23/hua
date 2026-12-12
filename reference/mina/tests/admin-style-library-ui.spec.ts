import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { StyleLibraryImportSchema } from '../packages/contracts/src/modules/style-library/style-library.schemas'
import type { StyleLibraryAdminInput, StyleLibraryItem } from '@mina/contracts/modules/style-library'
import { pasteImage } from './helpers/paste-image'

const harness = '/src/test-harnesses/admin-console/index.html?style-library'
const stamp = '2026-10-22T00:00:00.000Z'
const style = { name: '水墨电影', summary: '克制的水墨画面', imagePrompt: '柔和侧光与水墨纹理', videoPrompt: '缓慢稳定的运镜' }
const coverUrl = 'https://images.example/cover.jpg'
const previewUrl = 'https://images.example/preview.jpg'
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function prepare(page: Page, role = 'operator', initialItems: StyleLibraryItem[] = []) {
  const user = { id: 'operator', username: 'operator', role, createdAt: stamp, updatedAt: stamp }
  const auth = { user, session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' } }
  await page.addInitScript(auth => { localStorage.setItem('mina.locale', 'zh-Hans'); localStorage.setItem('mina.auth.session', JSON.stringify(auth)) }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/style-library/admin/tags', route => route.fulfill({ json: { items: [] } }))
  await page.route('https://images.example/**', route => route.fulfill({ contentType: 'image/png', body: pixel }))
  let items: StyleLibraryItem[] = initialItems
  const writes: StyleLibraryAdminInput[] = []
  await page.route('**/api/style-library/admin/list', route => route.fulfill({ json: { items } }))
  await page.route(url => url.pathname === '/api/style-library/admin' || /^\/api\/style-library\/admin\/style_\d+$/.test(url.pathname), route => {
    const input = route.request().postDataJSON() as StyleLibraryAdminInput
    writes.push(input)
    const id = items[0]?.id ?? `style_${items.length}`
    const seen = new Set<string>()
    const media: StyleLibraryItem['media'] = [
      ...(input.coverUrl ? [{ id: 'external-cover', role: 'cover' as const, source: 'external' as const, url: input.coverUrl }] : []),
      ...(input.previewUrls ?? []).map((url, index) => ({ id: `external-preview-${index}`, role: 'preview' as const, source: 'external' as const, url })),
      ...input.media.map(media => ({ id: media.mediaObjectId, role: media.role, url: `mina://media/${media.mediaObjectId}` })),
    ].filter(item => { if (seen.has(item.url)) return false; seen.add(item.url); return true })
    const item: StyleLibraryItem = { id, slug: id, name: input.name, summary: input.summary, image: { prompt: input.imagePrompt }, video: { prompt: input.videoPrompt }, referenceNotes: input.referenceNotes, tags: [], media, status: input.status, visible: input.visible, sortOrder: input.sortOrder, coverUrl: input.coverUrl, previewUrls: input.previewUrls, createdAt: stamp, updatedAt: stamp }
    items = [item]
    return route.fulfill({ status: route.request().method() === 'POST' ? 201 : 200, json: { item } })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  return writes
}

const savedStyle: StyleLibraryItem = {
  id: 'style_0', slug: 'style_0', name: style.name, summary: style.summary,
  image: { prompt: style.imagePrompt }, video: { prompt: style.videoPrompt }, referenceNotes: [],
  tags: [], status: 'published', visible: true, sortOrder: 0, createdAt: stamp, updatedAt: stamp,
  media: [{ id: 'saved-cover', role: 'cover', url: '/api/style-library/style_0/media/saved-cover' }],
}

for (const role of ['operator', 'admin']) {
  test(`${role} sees saved template images in the list and reopened editor after refreshing failed redirects`, async ({ page, context }) => {
    const writes = await prepare(page, role, [savedStyle])
    await context.addCookies([{ name: 'mina_session', value: role, url: 'http://127.0.0.1:3120' }])
    const requests: string[] = []
    await page.route(url => url.pathname === '/api/style-library/admin/style_0/media/saved-cover', async route => {
      const request = route.request()
      expect(request.headers()['authorization']).toBeUndefined()
      expect(await request.headerValue('cookie')).toContain(`mina_session=${role}`)
      const url = new URL(request.url())
      requests.push(url.toString())
      if (!url.searchParams.has('_r')) return route.fulfill({ status: 403 })
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64"/></svg>' })
    })
    await page.goto(harness)
    const row = page.getByRole('button', { name: /水墨电影/ })
    await expect.poll(() => row.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
    await expect(row.locator('img')).toHaveAttribute('src', /\?_r=1$/)
    await row.click()
    const editor = page.getByRole('dialog')
    const preview = editor.locator('img')
    await preview.scrollIntoViewIfNeeded()
    await expect.poll(() => preview.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
    await expect(editor.getByTestId('style-image-placeholder')).toHaveCount(0)
    await editor.getByRole('button', { name: '保存模板' }).click()
    await expect(editor).toHaveCount(0)
    expect(writes[0]!.media).toEqual([{ mediaObjectId: 'saved-cover', role: 'cover', sortOrder: 0 }])
    // Reload clears locally uploaded preview URLs and exercises persisted media again.
    await page.reload()
    await expect.poll(() => row.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
    expect(requests.some(url => new URL(url).searchParams.get('_r') === '1')).toBe(true)
  })
}

test('unavailable saved style images stop retrying and keep the existing placeholder', async ({ page }) => {
  await prepare(page, 'operator', [savedStyle])
  const requests: string[] = []
  await page.route(url => url.pathname === '/api/style-library/admin/style_0/media/saved-cover', route => {
    requests.push(route.request().url())
    return route.fulfill({ status: 404 })
  })
  await page.goto(harness)
  await expect(page.getByTestId('style-image-placeholder')).toBeVisible()
  expect(requests.map(url => new URL(url).searchParams.get('_r'))).toEqual([null, '1', '2'])
})

for (const role of ['operator', 'admin']) {
  test(`${role} imports pasted JSON, reviews it, and publishes without images`, async ({ page }) => {
    const writes = await prepare(page, role)
    await page.goto(harness)
    await page.getByRole('button', { name: '导入风格', exact: true }).click()
    await page.getByRole('textbox', { name: '风格 JSON 内容' }).fill(JSON.stringify(style))
    await page.getByRole('button', { name: '载入并编辑' }).click()
    const editor = page.getByRole('dialog')
    await expect(editor.getByRole('textbox', { name: '风格名称' })).toHaveValue(style.name)
    await expect(editor.getByRole('switch', { name: '展示给用户' })).not.toBeChecked()
    expect(writes).toHaveLength(0)
    await editor.getByRole('switch', { name: '展示给用户' }).click()
    await editor.getByRole('button', { name: '保存模板' }).click()
    await expect(editor).toHaveCount(0)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ ...style, media: [], status: 'published', visible: true })
    await expect(page.getByTestId('style-image-placeholder')).toBeVisible()
  })
}

test('imports a JSON file with URLs, saves a draft, and preserves links when editing', async ({ page }) => {
  const writes = await prepare(page)
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  await page.getByLabel('选择 JSON 文件', { exact: true }).setInputFiles({ name: 'style.json', mimeType: 'application/json', buffer: Buffer.from('\uFEFF' + JSON.stringify({ ...style, coverUrl, previewUrls: [previewUrl, coverUrl] })) })
  await page.getByRole('button', { name: '载入并编辑' }).click()
  const editor = page.getByRole('dialog')
  await expect(editor.getByLabel('封面链接（选填）')).toHaveValue(coverUrl)
  await expect(editor.getByLabel('预览图链接（选填，每行一个，最多 8 张）')).toHaveValue(`${previewUrl}\n${coverUrl}`)
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[0]).toMatchObject({ status: 'draft', visible: false, coverUrl, previewUrls: [previewUrl, coverUrl], media: [] })
  await page.getByRole('button', { name: /水墨电影/ }).click()
  await expect(editor.getByLabel('封面链接（选填）')).toHaveValue(coverUrl)
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[1]?.media).toEqual([])
  expect(writes[1]?.previewUrls).toEqual([previewUrl, coverUrl])
})

test('reports malformed JSON, unsupported fields and invalid image links without writing', async ({ page }) => {
  const writes = await prepare(page)
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  const text = page.getByRole('textbox', { name: '风格 JSON 内容' })
  await text.fill('{')
  await page.getByRole('button', { name: '载入并编辑' }).click()
  await expect(page.getByRole('alert')).toContainText('JSON 格式不正确')
  await text.fill(JSON.stringify({ ...style, coverUrl: 'javascript:alert(1)', imagePromt: 'typo' }))
  await page.getByRole('button', { name: '载入并编辑' }).click()
  await expect(page.getByRole('alert')).toContainText('coverUrl')
  await expect(page.getByRole('alert')).toContainText('imagePromt')
  expect(writes).toHaveLength(0)
})

test('unavailable cover links fall back to the placeholder and links remain editable', async ({ page }) => {
  await prepare(page)
  await page.route('https://images.example/**', route => route.fulfill({ status: 404 }))
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  await page.getByRole('textbox', { name: '风格 JSON 内容' }).fill(JSON.stringify({ ...style, coverUrl }))
  await page.getByRole('button', { name: '载入并编辑' }).click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('封面链接（选填）').scrollIntoViewIfNeeded()
  await expect(editor.getByTestId('style-image-placeholder')).toBeVisible()
  await expect(editor.getByLabel('封面链接（选填）')).toHaveValue(coverUrl)
})

test('the import dialog fits a narrow screen', async ({ page }) => {
  await prepare(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  const box = await page.getByRole('dialog').boundingBox()
  expect(box!.width).toBeLessThanOrEqual(390)
  expect(box!.height).toBeLessThanOrEqual(844)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
})

test('regular users cannot access style import', async ({ page }) => {
  await prepare(page, 'user')
  await page.goto(harness)
  await expect(page.getByText('需要管理员权限才能访问该页面。')).toBeVisible()
  await expect(page.getByRole('button', { name: '导入风格' })).toHaveCount(0)
})

test('offers a valid JSON example and refuses oversized files', async ({ page }) => {
  await prepare(page)
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载 JSON 示例' }).click()
  const file = await downloaded
  const example = StyleLibraryImportSchema.parse(JSON.parse(await readFile((await file.path())!, 'utf8')))
  expect(example.name).toBeTruthy()
  await page.getByLabel('选择 JSON 文件', { exact: true }).setInputFiles({ name: 'big.json', mimeType: 'application/json', buffer: Buffer.alloc(1024 * 1024 + 1, ' ') })
  await expect(page.getByRole('alert')).toHaveText('JSON 内容不能超过 1 MB。')
  await expect(page.getByRole('button', { name: '载入并编辑' })).toBeDisabled()
})

async function mockImageUploads(page: Page, beforeUpload?: (attempt: number) => Promise<boolean | void> | boolean | void) {
  const uploads: string[] = []
  await page.route(url => url.pathname === '/api/media-objects', async route => {
    const id = `style-paste-${uploads.length + 1}`
    uploads.push(id)
    expect(route.request().postData()).toContain('public_library')
    if (await beforeUpload?.(uploads.length) === false) return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'Upload failed' } } })
    return route.fulfill({ json: { item: {
      id, accountId: 'operator', kind: 'image', status: 'ready', bucket: 'test', storageKey: `users/operator/${id}.png`, url: `s3://private/${id}`,
      mimeType: 'image/png', byteSize: 100, origin: 'user_upload', purpose: 'public_library', retention: 'library', createdAt: stamp, updatedAt: stamp,
    } } })
  })
  await page.route(url => /^\/api\/media-objects\/[^/]+\/content$/.test(url.pathname) || /^\/api\/style-library\/admin\/style_\d+\/media\//.test(url.pathname), route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64"/></svg>',
  }))
  return uploads
}

async function importForEditing(page: Page, input: object = style) {
  await page.goto(harness)
  await page.getByRole('button', { name: '导入风格', exact: true }).click()
  await page.getByRole('textbox', { name: '风格 JSON 内容' }).fill(JSON.stringify(input))
  await page.getByRole('button', { name: '载入并编辑' }).click()
  return page.getByRole('dialog')
}

test('style editors paste cover and preview images from anywhere in the dialog, including an existing template', async ({ page }) => {
  const writes = await prepare(page)
  const uploads = await mockImageUploads(page)
  const editor = await importForEditing(page)
  const textStyle = (element: Element) => {
    const style = getComputedStyle(element)
    return { fontSize: style.fontSize, lineHeight: style.lineHeight, color: style.color }
  }
  const pasteHintStyle = await editor.getByText('复制图片后，在此窗口按 Ctrl/⌘+V 粘贴。', { exact: true }).evaluate(textStyle)
  expect(pasteHintStyle).toMatchObject({ fontSize: '12px', lineHeight: '20px' })
  expect(pasteHintStyle).toEqual(await editor.getByText(/图片可选，可上传图片或填写外链/).evaluate(textStyle))
  const name = editor.getByRole('textbox', { name: '风格名称' })
  await name.focus()
  expect(await pasteImage(page, { type: 'application/pdf' })).toBe(false)
  expect(await pasteImage(page, { text: '保留文字粘贴' })).toBe(false)
  expect(uploads).toHaveLength(0)
  await expect(name).toHaveValue(style.name)
  expect(await pasteImage(page)).toBe(true)
  const first = editor.locator('img[src*="/api/media-objects/style-paste-1/content"]')
  await first.scrollIntoViewIfNeeded()
  await expect.poll(() => first.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
  expect(await pasteImage(page, { name: 'preview.png' })).toBe(true)
  await expect(editor.locator('img[src*="/api/media-objects/style-paste-2/content"]')).toBeVisible()
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[0]!.media).toEqual([
    { mediaObjectId: 'style-paste-1', role: 'cover', sortOrder: 0 },
    { mediaObjectId: 'style-paste-2', role: 'preview', sortOrder: 1 },
  ])
  await page.getByRole('button', { name: /水墨电影/ }).click()
  await editor.getByRole('textbox', { name: '风格名称' }).focus()
  expect(await pasteImage(page, { name: 'another-preview.png' })).toBe(true)
  await expect(editor.locator('img[src*="/api/media-objects/style-paste-3/content"]')).toBeVisible()
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[1]!.media).toHaveLength(3)
  expect(writes[1]!.media[2]).toMatchObject({ role: 'preview', sortOrder: 2 })
  expect(await pasteImage(page, { name: 'outside.png' })).toBe(false)
  expect(uploads).toHaveLength(3)
})

test('style image pastes respect the upload-in-progress guard and the shared nine-image limit', async ({ page }) => {
  const writes = await prepare(page)
  let finishUpload!: () => void
  const gate = new Promise<void>(resolve => { finishUpload = resolve })
  const uploads = await mockImageUploads(page, () => gate)
  const previewUrls = Array.from({ length: 7 }, (_, index) => `https://images.example/preview-${index}.png`)
  const editor = await importForEditing(page, { ...style, coverUrl, previewUrls })
  await editor.getByRole('textbox', { name: '风格名称' }).focus()
  expect(await pasteImage(page)).toBe(true)
  await expect.poll(() => uploads.length).toBe(1)
  expect(await pasteImage(page, { name: 'while-uploading.png' })).toBe(false)
  finishUpload()
  await expect(editor.locator('img[src*="/api/media-objects/style-paste-1/content"]')).toBeVisible()
  await expect(editor.locator('input[type="file"]')).toHaveCount(0)
  expect(await pasteImage(page, { name: 'tenth-image.png' })).toBe(false)
  expect(uploads).toHaveLength(1)
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[0]).toMatchObject({ coverUrl, previewUrls, media: [{ mediaObjectId: 'style-paste-1', role: 'preview', sortOrder: 0 }] })
})

test('a failed pasted style-image upload can be retried without adding a broken preview', async ({ page }) => {
  const writes = await prepare(page)
  const uploads = await mockImageUploads(page, attempt => attempt !== 1)
  const editor = await importForEditing(page)
  await editor.getByRole('textbox', { name: '风格名称' }).focus()
  expect(await pasteImage(page)).toBe(true)
  await expect.poll(() => uploads.length).toBe(1)
  await expect(editor.locator('input[type="file"]')).toBeEnabled()
  await expect(editor.locator('img[src*="/api/media-objects/"]')).toHaveCount(0)
  expect(await pasteImage(page)).toBe(true)
  await expect(editor.locator('img[src*="/api/media-objects/style-paste-2/content"]')).toBeVisible()
  await editor.getByRole('button', { name: '保存模板' }).click()
  await expect(editor).toHaveCount(0)
  expect(writes[0]!.media).toEqual([{ mediaObjectId: 'style-paste-2', role: 'cover', sortOrder: 0 }])
})
