import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-13T08:00:00.000Z'
const base = { accountId: 'account', status: 'active', sourceType: 'local_upload', sourceRef: {}, usageCount: 0, createdAt: now, updatedAt: now }
const tag = (id: string, name: string, systemKey?: string) => ({ id, name, slug: id, accountId: 'account', source: systemKey ? 'system' : 'custom', ...(systemKey ? { systemKey } : {}), sortOrder: 0, usageCount: 0, createdAt: now, updatedAt: now })
const imageStyle = tag('image-style', '图片风格', 'image_style')
const videoStyle = tag('video-style', '视频风格', 'video_style')
const savedText = { ...base, id: 'text', displayName: 'Moonlight', textContent: 'Soft blue light\nFine grain', tags: [imageStyle] }
const image = { ...base, id: 'image', displayName: 'Reference image', mediaObjectId: 'media', tags: [], mediaObject: {
  id: 'media', accountId: 'account', kind: 'image', status: 'ready', bucket: 'media', storageKey: 'media', url: 'mina://media/media', byteSize: 1024, mimeType: 'image/png', origin: 'user_upload', purpose: 'asset_library', retention: 'library', createdAt: now, updatedAt: now,
} }
async function setup(page: Page) {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  let tags = [imageStyle, videoStyle]
  let texts = [savedText]
  let failSave = false
  const saves: Record<string, unknown>[] = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    const query = new URL(route.request().url()).searchParams
    const method = route.request().method()
    if (path === '/api/assets/tags') {
      if (method === 'POST') { const created = tag('custom', route.request().postDataJSON().name); tags = [...tags, created]; return route.fulfill({ json: { item: created } }) }
      return route.fulfill({ json: { items: tags } })
    }
    if (path === '/api/assets/text') {
      const body = route.request().postDataJSON()
      saves.push(body)
      if (failSave) return route.fulfill({ status: 503, json: { error: { code: 'SAVE_FAILED', message: '请重试保存' } } })
      const item = { ...base, ...body, id: `new-${texts.length}`, tags: tags.filter(tag => body.tagIds?.includes(tag.id)) }
      texts = [...texts, item]
      return route.fulfill({ status: 201, json: { item } })
    }
    if (path === '/api/assets') return route.fulfill({ json: { folders: [], items: query.get('kind') === 'image' ? [image] : texts } })
    if (path.startsWith('/api/assets/') && path.endsWith('/use')) {
      const id = path.split('/').at(-2)
      return route.fulfill({ json: { item: id === image.id ? image : texts.find(item => item.id === id) } })
    }
    if (path.startsWith('/api/assets/') && method === 'PATCH') {
      const body = route.request().postDataJSON()
      const index = texts.findIndex(item => item.id === path.split('/').at(-1))
      if (body.folderId === null) delete body.folderId
      texts[index] = { ...texts[index]!, ...body, tags: tags.filter(tag => body.tagIds?.includes(tag.id)) }
      return route.fulfill({ json: { item: texts[index] } })
    }
    if (path.endsWith('/content')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="seagreen"/></svg>' })
    if (path === '/api/media-objects/media') return route.fulfill({ json: { item: image.mediaObject } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/text-assets/index.html')
  await expect(page.getByRole('button', { name: '新建文本', exact: true })).toBeVisible()
  return { errors, saves, failSave: (value: boolean) => { failSave = value } }
}

test('create ordinary text, retain the draft on save failure, and edit tags', async ({ page }, testInfo) => {
  const state = await setup(page)
  await page.getByRole('button', { name: '新建文本', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建文本' })
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('Reusable note')
  await dialog.getByRole('textbox', { name: '文本内容', exact: true }).fill('A reusable production note')
  state.failSave(true)
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('请重试保存')
  await expect(dialog.getByRole('textbox', { name: '文本内容', exact: true })).toHaveValue('A reusable production note')
  state.failSave(false)
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(state.saves.at(-1)?.tagIds).toEqual([])
  const card = page.locator('article').filter({ hasText: 'Reusable note' })
  await card.getByRole('button', { name: /资产预览|预览/ }).click()
  const editor = page.getByRole('dialog', { name: '编辑文本' })
  await editor.getByRole('button', { name: '视频风格', exact: true }).click()
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await expect(card).toContainText('视频风格')
  await page.screenshot({ path: testInfo.outputPath('text-library.png') })
  expect(state.errors).toEqual([])
})

test('save a style with its preset tag and a custom tag', async ({ page }, testInfo) => {
  const state = await setup(page)
  await page.getByRole('button', { name: 'style', exact: true }).click()
  await page.locator('[data-style-section="imagePrompt"]').getByRole('button', { name: '保存到资产库' }).click()
  const dialog = page.getByRole('dialog', { name: '新建文本' })
  await expect(dialog.getByRole('textbox', { name: '文本内容' })).toHaveValue('Soft light\nFine grain')
  await expect(dialog.getByRole('button', { name: '图片风格', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('textbox', { name: '自定义标签' }).fill('电影感')
  await dialog.getByRole('button', { name: '添加标签', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '电影感', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: testInfo.outputPath('save-style.png') })
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(state.saves[0]).toMatchObject({ textContent: 'Soft light\nFine grain', tagIds: ['image-style', 'custom'] })
  expect(state.errors).toEqual([])
})

test('insert a saved text at the prompt selection without losing surrounding text', async ({ page }) => {
  const state = await setup(page)
  await page.getByRole('button', { name: 'prompt', exact: true }).click()
  const prompt = page.getByRole('textbox')
  await prompt.fill('Before old after')
  await prompt.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(7, 10) })
  await page.getByRole('button', { name: '插入引用', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '全局资产库' })
  await dialog.getByRole('button', { name: /Moonlight/ }).click()
  await dialog.getByRole('button', { name: '插入引用', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(prompt).toHaveValue('Before Soft blue light\nFine grain after')
  await expect(prompt).toBeFocused()
  // The inserted copy is pointed out, and typing dismisses the mark.
  const mark = page.locator('[data-inserted-text-highlight] mark')
  await expect(mark).toHaveText('Soft blue light\nFine grain')
  await page.keyboard.type('!')
  await expect(mark).toHaveCount(0)
  await expect(prompt).toHaveValue('Before Soft blue light\nFine grain! after')
  expect(state.errors).toEqual([])
})

test('the full prompt editor inserts a saved text at its own caret and marks it', async ({ page }, testInfo) => {
  const state = await setup(page)
  await page.getByRole('button', { name: 'prompt', exact: true }).click()
  await page.getByRole('textbox').fill('Opening line. Closing line.')
  await page.getByRole('button', { name: '展开编辑', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '提示词' })
  const text = editor.getByRole('textbox')
  await text.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(14, 14))
  await editor.getByRole('button', { name: '插入引用', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '全局资产库' })
  await picker.getByRole('button', { name: /Moonlight/ }).click()
  await picker.getByRole('button', { name: '插入引用', exact: true }).click()
  await expect(picker).toBeHidden()
  await expect(text).toHaveValue('Opening line. Soft blue light\nFine grain\nClosing line.')
  await expect(text).toBeFocused()
  expect(await text.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(14 + 'Soft blue light\nFine grain\n'.length)
  const mark = editor.locator('[data-inserted-text-highlight] mark')
  await expect(mark).toHaveText('Soft blue light\nFine grain')
  // The mark lies over the inserted words, not elsewhere in the text.
  const markBox = (await mark.boundingBox())!, textBox = (await text.boundingBox())!
  expect(markBox.y).toBeGreaterThanOrEqual(textBox.y)
  await page.screenshot({ path: testInfo.outputPath('inserted-text-highlight.png') })
  await expect(mark).toHaveCount(0, { timeout: 4000 })
  expect(state.errors).toEqual([])
})

test('style chat references saved text and images through a nested asset dialog', async ({ page }, testInfo) => {
  const state = await setup(page)
  await page.getByRole('button', { name: 'Style chat', exact: true }).click()
  const chat = page.getByRole('dialog', { name: 'Style chat', exact: true })
  await chat.getByRole('button', { name: '全局资产库', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '全局资产库', exact: true })
  await picker.getByRole('button', { name: /Moonlight/ }).click()
  await picker.getByRole('button', { name: '插入引用', exact: true }).click()
  await expect(chat.getByRole('textbox')).toHaveValue(savedText.textContent)
  await chat.getByRole('button', { name: '全局资产库', exact: true }).click()
  await picker.getByRole('button', { name: '图像', exact: true }).click()
  await picker.getByRole('button', { name: /Reference image/ }).click()
  await picker.getByRole('button', { name: '插入引用', exact: true }).click()
  await expect(chat).toContainText('Reference image')
  await page.screenshot({ path: testInfo.outputPath('style-reference-chat.png') })
  await chat.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(chat.getByTestId('sent')).toContainText('"type":"image","mediaObjectId":"media"')
  await expect(chat.getByTestId('sent')).toContainText('Soft blue light')
  expect(state.errors).toEqual([])
})

test('mobile reference picker previews saved text and keeps insertion reachable', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 667 })
  const state = await setup(page)
  await page.getByRole('button', { name: 'prompt', exact: true }).click()
  await page.getByRole('button', { name: '插入引用', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '全局资产库', exact: true })
  await picker.getByRole('button', { name: /Moonlight/ }).click()
  await picker.getByRole('button', { name: '预览与详情', exact: true }).click()
  const insert = picker.getByRole('button', { name: '插入引用', exact: true })
  await expect(insert).toBeInViewport()
  const bounds = await picker.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(667)
  await page.screenshot({ path: testInfo.outputPath('mobile-reference-picker.png') })
  await insert.click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveValue(/Soft blue light/)
  expect(state.errors).toEqual([])
})

for (const viewport of [{ width: 375, height: 667 }, { width: 1440, height: 900 }]) {
  test(`text editor stays within the viewport at ${viewport.width}px`, async ({ page }) => {
    await setup(page)
    await page.setViewportSize(viewport)
    await page.getByRole('button', { name: '新建文本', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建文本' })
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
    const save = dialog.getByRole('button', { name: '保存', exact: true })
    await expect(save).toBeVisible()
    const style = await save.evaluate(element => { const value = getComputedStyle(element); return { height: value.height, radius: value.borderRadius, font: value.fontSize } })
    expect(style).toEqual({ height: '32px', radius: '6px', font: '14px' })
  })
}
