import { expect, test, type Page } from '@playwright/test'
const initial = '  【我的分集】\n@阿雨：「$schema 不是业务字段。」\n#ep 99 只是戏中信件\n\n尾声  '
const base = '/src/test-harnesses/editor/index.html'
async function setup(page: Page, readonly = false, delayed = false, content = initial) {
  const saves: any[] = [], requests: any[] = []
  let release: (() => void) | undefined
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/selection-assistant')) {
      requests.push(route.request().postDataJSON())
      if (delayed) await new Promise<void>(resolve => { release = resolve })
      return route.fulfill({ json: { reply: '只针对选中内容的建议', replacement: '改写内容' } })
    }
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON(); saves.push(payload)
      return route.fulfill({ json: { item: { id: 'doc-editor', scriptId: 'script-editor', accountId: 'account', docType: 'episode_screenplay',
        title: '正文', content: payload.content, version: payload.expectedVersion + 1, actorType: 'human', changeKind: 'manual',
        createdAt: '2026-09-07T00:00:00.000Z', updatedAt: '2026-09-07T00:00:01.000Z' } } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto(`${base}?mode=writing&content=${encodeURIComponent(content)}${readonly ? '&readonly' : ''}`)
  await expect(page.locator('[data-slate-editor]')).toBeVisible()
  return { saves, requests, release: () => release?.(), ready: () => Boolean(release) }
}
async function select(page: Page, text = '戏中信件') {
  await page.locator('[data-slate-editor]').click()
  // Let Slate finish synchronizing the click selection before selecting the test range.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.evaluate(text => {
    const element = [...document.querySelectorAll('[data-slate-string]')].find(item => item.textContent?.includes(text))!
    const start = element.textContent!.indexOf(text)
    const range = document.createRange()
    range.setStart(element.firstChild!, start); range.setEnd(element.firstChild!, start + text.length)
    const selection = window.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  }, text)
  await expect(page.locator('[data-script-toolbar="selection"]')).toBeVisible()
}
async function assistant(page: Page) {
  await select(page)
  await page.keyboard.press('Control+j')
}
async function append(page: Page, text: string) {
  await page.locator('[data-slate-editor]').focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(text)
}

test('free document autosave retains literal markers, whitespace and version ownership', async ({ page }) => {
  const state = await setup(page)
  const editor = page.locator('[data-slate-editor]')
  const revised = initial + '\n△ 任意提示符，无固定记录格式。'
  await append(page, '\n△ 任意提示符，无固定记录格式。')
  await expect.poll(() => state.saves.length).toBe(1)
  expect(state.saves[0]).toMatchObject({ content: revised, expectedVersion: 1, changeKind: 'manual' })
  await append(page, '\n下一行')
  await expect.poll(() => state.saves.length).toBe(2)
  expect(state.saves[1].expectedVersion).toBe(2)
  await page.getByRole('button', { name: 'Readonly', exact: true }).click()
  await expect(editor).toHaveAttribute('contenteditable', 'false')
})

test('generation closes the selection assistant and locks edits and AI shortcuts until it finishes', async ({ page }) => {
  const state = await setup(page)
  await assistant(page)
  await expect(page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })).toBeVisible()
  // Simulate an external job starting while the popover is still open.
  await page.getByRole('button', { name: 'Toggle generation', exact: true }).dispatchEvent('click')
  const editor = page.locator('[data-slate-editor]')
  await expect(editor).toHaveAttribute('contenteditable', 'false')
  await expect(page.getByRole('textbox', { name: /Tell AI|Ask about/ })).toHaveCount(0)
  await editor.focus()
  await page.keyboard.press('Control+j')
  await expect(page.getByRole('textbox', { name: /Tell AI|Ask about/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /AI selection edit|选区 AI/ })).toHaveCount(0)
  await expect(page.getByText('AI is writing. Editing resumes when it finishes.', { exact: true }).last()).toBeVisible()
  expect(state.requests).toHaveLength(0)
  expect(state.saves).toHaveLength(0)
  await page.getByRole('button', { name: 'Toggle generation', exact: true }).click()
  await expect(editor).toHaveAttribute('contenteditable', 'true')
  await assistant(page)
  await expect(page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })).toBeVisible()
})

test('a selection response arriving during generation cannot change the manuscript', async ({ page }) => {
  const state = await setup(page, false, true)
  await assistant(page)
  const input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('改写'); await input.press('Enter')
  await expect.poll(state.ready).toBe(true)
  await page.getByRole('button', { name: 'Toggle generation', exact: true }).dispatchEvent('click')
  const response = page.waitForResponse(response => response.url().endsWith('/selection-assistant'))
  state.release(); await response
  await expect(page.locator('[data-slate-editor]')).toHaveAttribute('contenteditable', 'false')
  await expect(page.locator('[data-slate-editor]')).not.toContainText('改写内容')
  await page.getByRole('button', { name: 'Toggle generation', exact: true }).click()
  await expect(page.locator('[data-slate-editor]')).toContainText('戏中信件')
  expect(state.saves).toHaveLength(0)
})

for (const readonly of [false, true]) test(`free document selection uses whole-document coordinates and honors readonly=${readonly}`, async ({ page }) => {
  const state = await setup(page, readonly)
  await assistant(page)
  const input = page.getByRole('textbox', { name: readonly ? 'Ask about this passage…' : 'Tell AI how to revise this selection…' })
  await input.fill('改写这句'); await input.press('Enter')
  await expect.poll(() => state.requests.length).toBe(1)
  expect(state.requests[0]).toMatchObject({ scope: 'document', sectionContent: initial, mode: readonly ? 'ask' : 'edit', expectedDocumentVersion: 1 })
  expect(state.requests[0].sectionId).toBeUndefined()
  expect(initial.slice(state.requests[0].selection.start, state.requests[0].selection.end)).toBe('戏中信件')
  if (readonly) {
    await expect(page.getByText('只针对选中内容的建议', { exact: true })).toBeVisible()
    expect(state.saves).toHaveLength(0)
  } else {
    await expect.poll(() => state.saves.length).toBe(1)
    expect(state.saves[0]).toMatchObject({ content: initial.replace('戏中信件', '改写内容'), changeKind: 'selection' })
  }
})

test('late selection response cannot overwrite a newer manual draft', async ({ page }) => {
  const state = await setup(page, false, true)
  await assistant(page)
  const input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('改写'); await input.press('Enter')
  await expect.poll(state.ready).toBe(true)
  await page.getByRole('button', { name: 'Close selection conversation' }).click()
  const editor = page.locator('[data-slate-editor]')
  await append(page, '\n手工新稿')
  const response = page.waitForResponse(response => response.url().endsWith('/selection-assistant'))
  state.release(); await response
  await expect.poll(() => state.saves.length).toBe(1)
  expect(state.saves[0].content).toBe(initial + '\n手工新稿')
  await expect(editor).toContainText('手工新稿')
})

test('editable document discussion never applies replacement text', async ({ page }) => {
  const state = await setup(page)
  await assistant(page)
  await page.getByRole('button', { name: 'Discuss selection', exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Ask about this passage…' })
  await input.fill('分析这句话，不修改正文'); await input.press('Enter')
  await expect.poll(() => state.requests.length).toBe(1)
  expect(state.requests[0].mode).toBe('ask')
  await expect(page.getByText('只针对选中内容的建议', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close selection conversation' }).click()
  await expect(page.locator('[data-slate-editor]')).toContainText('戏中信件')
  expect(state.saves).toHaveLength(0)
})

test('workbench offers one rich editing view with selection AI and undo', async ({ page }) => {
  const content = '# 创意方案\n\n这是**重点**。\n\n- 保留人物\n- 保留冲突\n\n## 自由锚点 [sec_author]\n\n#ep 1 [ep_author]\n<!-- 自定义 -->'
  const state = await setup(page, false, false, content)
  const editor = page.locator('[data-slate-editor]')
  await expect(editor.locator('.slate-h1')).toHaveText('创意方案')
  await expect(editor.locator('strong')).toHaveText('重点')
  await expect(editor.locator('li')).toHaveCount(2)
  await expect(editor.locator('.slate-script-section, .slate-script-record')).toHaveCount(0)
  expect(state.saves).toHaveLength(0)
  await select(page, '重点')
  await page.locator('[data-script-toolbar="selection"]').getByRole('button', { name: 'Italic', exact: true }).click()
  await expect.poll(() => state.saves.length).toBe(1)
  expect(state.saves[0].content).toBe(content.replace('**重点**', '***重点***'))
  await expect(page.getByRole('tab')).toHaveCount(0)
  await expect(page.getByText('Markdown source', { exact: true })).toHaveCount(0)
  await expect(editor.locator('strong em, em strong')).toHaveText('重点')
  await editor.focus(); await page.keyboard.press('Control+z')
  await expect.poll(() => state.saves.length).toBe(2)
  expect(state.saves[1].content).toBe(content)
  await select(page, '重点')
  await page.locator('[data-script-toolbar="selection"]').getByRole('button', { name: /AI selection edit/ }).click()
  await page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' }).fill('把这处写具体')
  await expect(page.locator('[data-script-ai-selection]')).toHaveText('重点')
  await page.screenshot({ path: '/tmp/mina-restored-plate.png' })
  await page.getByRole('button', { name: 'Close selection conversation' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await select(page, '重点')
  await page.locator('[data-script-toolbar="selection"]').getByRole('button', { name: /AI selection edit/ }).click()
  await expect(page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: '/tmp/mina-restored-plate-mobile.png' })
})

test('discussion can become two successive selection edits with an open conversation and immutable change details', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const state = await setup(page)
  let edits = 0
  await page.route('**/selection-assistant', async route => {
    const input = route.request().postDataJSON(); state.requests.push(input)
    return route.fulfill({ json: input.mode === 'ask' ? { reply: '先让人物犹豫，再作决定。' } : { reply: '', replacement: ++edits === 1 ? '第一轮改写的信件' : '第二轮信件' } })
  })
  await assistant(page)
  await page.getByRole('button', { name: 'Discuss selection', exact: true }).click()
  let input = page.getByRole('textbox', { name: 'Ask about this passage…' })
  await input.fill('先讨论人物动机'); await input.press('Enter')
  await expect(page.getByText('先让人物犹豫，再作决定。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Rewrite selection', exact: true }).click()
  input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('按刚才讨论的改'); await input.press('Enter')
  await expect(page.locator('[data-slate-editor]')).toContainText('第一轮改写的信件')
  await expect(input).toBeVisible(); await expect(input).toBeEmpty()
  const box = (await page.locator('[data-slot=popover-content]').filter({ has: input }).boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(680); expect(box.height).toBeGreaterThanOrEqual(650)
  await input.fill('基于这一版再缩短'); await input.press('Enter')
  await expect(page.locator('[data-slate-editor]')).toContainText('第二轮信件')
  expect(state.requests[1].conversationId).toBe(state.requests[0].conversationId)
  expect(state.requests[2]).toMatchObject({ conversationId: state.requests[0].conversationId, expectedDocumentVersion: 2,
    sectionContent: initial.replace('戏中信件', '第一轮改写的信件') })
  const latest = state.requests[2]
  expect(latest.sectionContent.slice(latest.selection.start, latest.selection.end)).toBe('第一轮改写的信件')
  expect(latest.history).toHaveLength(4)
  expect(state.saves.map(save => save.expectedVersion)).toEqual([1, 2])
  const changes = page.getByRole('button', { name: /Review changes/ })
  await expect(changes).toHaveCount(2)
  await changes.first().click()
  const diff = page.getByRole('dialog').last()
  await expect(diff).toContainText('戏中信件'); await expect(diff).toContainText('第一轮改写的信件')
  await expect(diff).not.toContainText('第二轮信件')
  await page.keyboard.press('Escape')
  await expect(input).toBeVisible()
  await page.screenshot({ path: 'output/screenwriting-selection-history.png' })
  await page.getByRole('button', { name: 'Close selection conversation' }).click()
  await select(page, '第二轮信件'); await page.keyboard.press('Control+j')
  await expect(page.getByText('先让人物犹豫，再作决定。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Review changes/ })).toHaveCount(2)
})

test('an unsaved manuscript is saved before selection AI and a failed save leaves the prompt available for retry', async ({ page }) => {
  const state = await setup(page)
  let rejectSave = true
  await page.route('**/script-documents/doc-editor', async route => {
    const payload = route.request().postDataJSON()
    if (rejectSave) return route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY_SAVE_ERROR', message: 'retry' } } })
    state.saves.push(payload)
    return route.fulfill({ json: { item: { id: 'doc-editor', scriptId: 'script-editor', accountId: 'account', docType: 'episode_screenplay', title: '正文', content: payload.content, version: payload.expectedVersion + 1, actorType: 'human', changeKind: payload.changeKind, createdAt: '2026-09-07T00:00:00.000Z', updatedAt: '2026-09-07T00:00:01.000Z' } } })
  })
  await append(page, '\n新的尾声')
  await assistant(page)
  const input = page.getByRole('textbox', { name: 'Tell AI how to revise this selection…' })
  await input.fill('修改选区'); await input.press('Enter')
  await expect(input).toHaveValue('修改选区')
  await expect(page.getByRole('alert').last()).toBeVisible()
  expect(state.requests).toHaveLength(0)
  rejectSave = false
  await input.press('Enter')
  await expect.poll(() => state.requests.length).toBe(1)
  expect(state.requests[0]).toMatchObject({ expectedDocumentVersion: 2, sectionContent: initial + '\n新的尾声' })
  await expect(page.locator('[data-slate-editor]')).toContainText('改写内容')
  await expect(input).toBeVisible()
})

test('the manuscript is readable in the panel while it is being written, and the saved document takes its place afterwards', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [] } }))
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.goto(`${base}?mode=writing&working&content=${encodeURIComponent('旧稿')}`)
  await expect(page.locator('[data-slate-editor]')).toContainText('旧稿')
  const write = (packet: { offset: number; text: string; done?: boolean }) => page.evaluate(packet => {
    (window as unknown as { scriptLiveText: { getState(): { apply(packet: unknown): void } } }).scriptLiveText.getState().apply({
      phase: 'model_text', stepRunId: 'step-run', modelCallId: 'call', documentId: 'doc-editor', ...packet })
  }, packet)
  const live = page.getByTestId('script-live-text')
  await expect(live).toHaveCount(0)
  await write({ offset: 0, text: '第一场 清晨' })
  await expect(live).toHaveText('第一场 清晨')
  await write({ offset: 6, text: '\n小王子给玫瑰浇水。' })
  await expect(live).toContainText('小王子给玫瑰浇水。')
  await expect(page.getByText('16 characters', { exact: false })).toBeVisible()
  // The old draft is covered, not shown under the new text.
  expect(await page.locator('[data-slate-editor]').evaluate(editor => {
    const box = editor.getBoundingClientRect()
    return document.elementFromPoint(box.left + 40, box.top + 30)?.closest('[data-testid="script-live-text"]') !== null
  })).toBe(true)
  // A long manuscript keeps its newest lines in view.
  await write({ offset: 16, text: '\n' + Array.from({ length: 80 }, (_, line) => `第 ${line + 1} 行`).join('\n') })
  await expect(live.getByText('第 80 行', { exact: false })).toBeInViewport()
  await page.evaluate(() => (window as unknown as { scriptLiveText: { getState(): { clear(): void } } }).scriptLiveText.getState().clear())
  await expect(live).toHaveCount(0)
  await expect(page.locator('[data-slate-editor]')).toContainText('旧稿')
})

