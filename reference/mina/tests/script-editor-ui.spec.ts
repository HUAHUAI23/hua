import { expect, test, type Page } from '@playwright/test'

const base = '/src/test-harnesses/editor/index.html'
const initial = '## 第一节 [sec_first]\n\n甲乙丙丁\n\n## 第二节 [sec_second]\n\n第二节正文'
const open = async (page: Page, query = '') => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.goto(`${base}${query}`)
  await expect(page.locator('[data-slate-editor]')).toBeVisible()
}
const select = async (page: Page, text: string, start: number, end: number) => {
  await page.locator('[data-slate-editor]').focus()
  await page.evaluate(({ text, start, end }) => {
    const element = [...document.querySelectorAll('[data-slate-string]')].find((item) => item.textContent === text)!
    const range = document.createRange()
    range.setStart(element.firstChild!, start)
    range.setEnd(element.firstChild!, end)
    const selection = window.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
  }, { text, start, end })
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text.slice(start, end))
}
const leaf = (page: Page, text: string) => page.locator('[data-slate-string]').filter({ hasText: new RegExp(`^${text}$`) })
const paragraph = (page: Page, text: string) => page.locator('[data-slate-editor] .slate-p').filter({ hasText: new RegExp(`^${text}$`) })

test('persistent and selection toolbars format text without changing protocol anchors', async ({ page }) => {
  await open(page)
  const toolbar = page.locator('[data-script-toolbar="formatting"]')
  for (const label of ['Bold', 'Italic', 'Code', 'Subheading', 'List', 'Numbered list', 'Quote']) {
    await expect(toolbar.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await select(page, '甲乙丙丁', 1, 3)
  await toolbar.getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(page.getByTestId('source')).toHaveText(initial.replace('甲乙丙丁', '甲**乙丙**丁'))
  await expect(leaf(page, '乙丙')).toHaveCSS('font-weight', '700')
  const floating = page.locator('[data-script-toolbar="selection"]')
  await floating.getByRole('button', { name: 'Italic', exact: true }).click()
  await expect(page.getByTestId('source')).toHaveText(initial.replace('甲乙丙丁', '甲***乙丙***丁'))
  await expect(leaf(page, '乙丙')).toHaveCSS('font-style', 'italic')
  await floating.getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(page.getByTestId('source')).toHaveText(initial.replace('甲乙丙丁', '甲*乙丙*丁'))
  await select(page, '第一节', 0, 3)
  for (const label of ['Subheading', 'List', 'Numbered list', 'Quote']) await expect(toolbar.getByRole('button', { name: label, exact: true })).toBeDisabled()
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled()
  await expect(page.getByTestId('source')).toContainText('[sec_first]')
})

test('readonly formatting controls stay visible and re-enable when editing resumes', async ({ page }) => {
  await open(page, '?readonly')
  const toolbar = page.locator('[data-script-toolbar="formatting"]')
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeDisabled()
  await select(page, '甲乙丙丁', 1, 3)
  const floating = page.locator('[data-script-toolbar="selection"]')
  for (const label of ['Bold', 'Italic', 'Code']) await expect(floating.getByRole('button', { name: label, exact: true })).toBeDisabled()
  await expect(floating.getByRole('button', { name: /AI selection edit/ })).toBeEnabled()
  await page.getByRole('button', { name: 'Readonly', exact: true }).click()
  await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled()
  await select(page, '甲乙丙丁', 1, 3)
  await floating.getByRole('button', { name: 'Code', exact: true }).click()
  await expect(page.getByTestId('source')).toHaveText(initial.replace('甲乙丙丁', '甲`乙丙`丁'))
})

test('continuous input and undo keep the caret; external versions reset old history', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message))
  await open(page)
  await leaf(page, '甲乙丙丁').click()
  await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight')
  await page.keyboard.type('XYZ', { delay: 60 })
  await expect(page.getByTestId('source')).toHaveText(initial.replace('甲乙丙丁', '甲乙XYZ丙丁'))
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('source')).toHaveText(initial)
  await page.getByRole('button', { name: 'Remote', exact: true }).click()
  await expect(leaf(page, '远端正文')).toBeVisible()
  await leaf(page, '远端正文').click(); await page.keyboard.press('Control+z')
  await expect(page.getByTestId('source')).toContainText('远端正文')
  expect(errors).toEqual([])
})

test('slash commands consume their range, filter, and insert cards as siblings', async ({ page }) => {
  const source = '## 人物 [sec_cast]\n\n#char 1 [ch_first]\nname: 林夏\n---\n正文'
  await open(page, `?content=${encodeURIComponent(source)}`)
  await leaf(page, '正文').click(); await page.keyboard.press('End'); await page.keyboard.press('Enter')
  await expect(page.locator('[data-script-placeholder]')).toBeVisible()
  await page.keyboard.type('/Character', { delay: 20 })
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await page.keyboard.type('新人物')
  await expect(page.getByTestId('source')).toContainText('#char 2 [ch_')
  await expect(page.getByTestId('source')).toContainText('name: 新人物')
  await expect(page.getByTestId('source')).not.toContainText('/Character')
  await expect(page.locator('[data-slate-editor] > .slate-script-record')).toHaveCount(2)
  await expect(page.locator('.slate-script-meta-entry').first()).toHaveCSS('grid-template-columns', /128px /)
})

test('slash in prose stays literal; Escape closes the command menu', async ({ page }) => {
  await open(page, '?content=abc')
  await leaf(page, 'abc').click(); await page.keyboard.press('End'); await page.keyboard.type('/def')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.getByTestId('source')).toHaveText('abc/def')
  await page.keyboard.press('Enter'); await page.keyboard.type('/')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('markdown input rules produce headings, lists and marks in the stable editor', async ({ page }) => {
  await open(page, '?content=')
  await page.locator('[data-slate-editor]').click()
  await page.keyboard.type('## Heading ')
  await expect(page.locator('.slate-h2')).toContainText('Heading')
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
  await page.keyboard.type('- item')
  await expect(page.locator('li')).toContainText('item')
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
  await page.keyboard.type('**bold** ')
  await expect(page.locator('strong.slate-bold')).toHaveText('bold')
})

test('readonly selection offers AI with exact source offsets and disabled formatting actions', async ({ page }) => {
  const content = '## 正文 [sec_script]\n\n\n3. 第一\n4. 第二\n'
  await open(page, `?readonly&content=${encodeURIComponent(content)}`)
  await select(page, '第二', 0, 2)
  await expect(page.getByRole('button', { name: /AI selection edit/ })).toBeVisible()
  await expect(page.locator('[data-script-toolbar="selection"]').getByRole('button', { name: 'Bold', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: /AI selection edit/ }).click()
  await page.getByLabel('Ask about selection').fill('分析这句')
  const request = JSON.parse(await page.getByTestId('request').textContent() ?? '{}')
  expect(content.slice(request.documentStart, request.documentEnd)).toBe('第二')
  expect(request.body.slice(request.start, request.end)).toBe('第二')
  await expect(page.getByTestId('source')).toHaveText(content)
})

test('offset navigation scrolls the actual target block into view', async ({ page }) => {
  const content = `## 第一节 [sec_first]\n\n${Array.from({ length: 50 }, (_, i) => `第${i}段正文`).join('\n\n')}\n\n## 第二节 [sec_second]\n\n末段`
  await open(page, `?content=${encodeURIComponent(content)}`)
  await expect(leaf(page, '第二节')).not.toBeInViewport()
  await page.getByRole('button', { name: 'Second section', exact: true }).click()
  await expect(leaf(page, '第二节')).toBeInViewport()
})

test('production studio assistant retains the selected range while composing', async ({ page }) => {
  await page.routeWebSocket(/\/api\//, () => {})
  const thread = { id: 'thread-editor', accountId: 'account', projectId: 'project-editor', purpose: 'document_selection', status: 'active', createdAt: '2026-09-06T00:00:00.000Z', updatedAt: '2026-09-06T00:00:00.000Z' }
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/threads')) return route.fulfill({ json: route.request().method() === 'POST' ? { item: thread } : { items: [thread] } })
    return route.fulfill({ json: { items: [] } })
  })
  await open(page, '?mode=studio')
  await select(page, '甲乙丙丁', 1, 3)
  await page.getByRole('button', { name: /AI selection edit/ }).click()
  const input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('改写')
  await expect(page.locator('[data-script-ai-selection]')).toHaveText('乙丙')
  await page.getByRole('button', { name: 'Send selection instruction' }).click()
  await expect(page.getByTestId('submitted')).toContainText('改写')
  const submitted = JSON.parse(await page.getByTestId('submitted').textContent() ?? '{}')
  expect(initial.slice(submitted.range.start, submitted.range.end)).toBe('乙丙')
})


test('the production script editor fills its panel and only the text column is capped', async ({ page }) => {
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: { items: [] } }))
  await page.setViewportSize({ width: 1600, height: 900 })
  await open(page, '?mode=studio')
  const toolbar = page.locator('[data-script-toolbar="formatting"]'), editor = page.locator('[data-slate-editor]')
  const bar = (await toolbar.boundingBox())!, text = (await editor.boundingBox())!
  // The toolbar spans the panel (it used to shrink to the text's own width)...
  expect(bar.width).toBeGreaterThan(1600 * 0.6)
  // ...while the reading column stays a comfortable line length, centred under it.
  expect(text.width).toBeLessThanOrEqual(56 * 16 + 1)
  expect(Math.abs((text.x + text.width / 2) - (bar.x + bar.width / 2))).toBeLessThan(2)
})

test('readonly studio questions use the text conversation without a document write target', async ({ page }) => {
  const messages: any[] = []
  const thread = { id: 'thread-editor', accountId: 'account', projectId: 'project-editor', purpose: 'document_selection', status: 'active', createdAt: '2026-09-06T00:00:00.000Z', updatedAt: '2026-09-06T00:00:00.000Z' }
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/threads')) return route.fulfill({ json: route.request().method() === 'POST' ? { item: thread } : { items: [thread] } })
    if (path.endsWith('/messages') && route.request().method() === 'POST') {
      const input = route.request().postDataJSON(); messages.push(input)
      return route.fulfill({ json: { item: { ...thread, threadId: thread.id, id: 'message-editor', role: 'user', status: 'sent', orderIndex: 0, parts: input.parts } } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await open(page, '?mode=studio&readonly')
  await select(page, '甲乙丙丁', 1, 3)
  await expect(page.getByRole('button', { name: /Ask AI/ })).toBeVisible()
  await page.keyboard.press('Control+j')
  const input = page.getByRole('textbox', { name: 'Ask about this passage…' })
  await input.fill('为什么这样写')
  await page.getByRole('button', { name: 'Send selection instruction' }).click()
  await expect.poll(() => messages.length).toBe(1)
  expect(messages[0]).toMatchObject({ chainKey: 'conversation.general' })
  await expect(input).toHaveValue('')
  expect(messages[0].documentTarget).toBeUndefined()
  expect(messages[0].parts[0].text).toContain('乙丙')
  await expect(paragraph(page, '甲乙丙丁')).toBeVisible()
  await expect(page.getByTestId('submitted')).toBeEmpty()
})

test('episode selection saves a dirty draft, stays open after two edits, and follows the latest selected text', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.routeWebSocket(/\/api\//, () => {})
  const now = '2026-09-06T00:00:00.000Z'
  let created = 0
  const threads: any[] = []
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/threads') && route.request().method() === 'POST') {
      const thread = { id: `thread-${++created}`, accountId: 'account', projectId: 'project-editor', purpose: 'document_selection', status: 'active', createdAt: now, updatedAt: now }
      threads.unshift(thread); return route.fulfill({ json: { item: thread } })
    }
    return route.fulfill({ json: { items: path.endsWith('/threads') ? threads : [] } })
  })
  await page.goto('/src/test-harnesses/editor/index.html?mode=studio&applySelection')
  const editor = page.locator('[data-slate-editor]')
  await editor.click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('\n手动尾声')
  await editor.click()
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-slate-string]')].find(el => el.textContent?.includes('甲乙丙丁'))!
    const range = document.createRange(); range.setStart(el.firstChild!, 1); range.setEnd(el.firstChild!, 3)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange'))
  })
  await page.getByRole('button', { name: /AI selection edit/ }).click()
  const input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('第一轮新句'); await page.getByRole('button', { name: 'Send selection instruction' }).click()
  await expect(editor).toContainText('甲第一轮新句丁')
  await expect(editor).toContainText('手动尾声')
  await expect(input).toBeVisible()
  const first = JSON.parse(await page.getByTestId('submitted').textContent() ?? '{}')
  expect(first.range.version).toBe(2)
  await input.fill('第二句'); await page.getByRole('button', { name: 'Send selection instruction' }).click()
  await expect(editor).toContainText('甲第二句丁')
  const second = JSON.parse(await page.getByTestId('submitted').textContent() ?? '{}')
  expect(second.range.version).toBe(3)
  expect(second.threadId).toBe(first.threadId)
  expect(second.range.end - second.range.start).toBe('第一轮新句'.length)
  await expect(input).toBeVisible()
})
