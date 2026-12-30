import { beginConnection, moveToHandle, replaceUpload } from './helpers/canvas.ts'
import { expandSidebar } from './helpers/sidebar.ts'
import { readFile } from 'node:fs/promises'
import { MOCK_PNG_BASE64, SAMPLE_SHOT_MP4_PATH } from './fixtures/three-shot-media.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { recording } from '../packages/generation/generation-openai-images/tests/fixtures/images.ts'
import { expect, test, type Locator, type Page } from 'playwright/test'
import { generatedThumbnail, withApp } from './fixtures.ts'
import { fillSceneAssetDialog } from './helpers/assets.ts'
import { dropVideo, openFirstSession, sendOrdinaryMessage } from './helpers/creation.ts'
import { annotateUpload, reopenAnnotation } from './helpers/image-annotation.ts'
import { collageUploads } from './helpers/image-collage.ts'
import { cropUpload } from './helpers/image-crop.ts'
import { expectDecoded } from './helpers/media.ts'
import { addImageNode, generateImage, generationNode, openSettings } from './helpers/product-ui.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

/** Wait until an element lies entirely inside the canvas pane, which excludes the docked conversation. */
async function expectInsideCanvas(page: Page, target: Locator) {
  await expect.poll(async () => {
    const box = await target.boundingBox()
    const pane = await page.locator('.react-flow__pane').boundingBox()
    return box !== null && pane !== null && box.x >= pane.x && box.y >= pane.y
      && box.x + box.width <= pane.x + pane.width && box.y + box.height <= pane.y + pane.height
  }).toBe(true)
}

/** Create an image generation node through the "New node" menu, which leaves it selected with its composer open. */
test('启动桌面应用后立即新建画布', async () => {
  await withApp(async ({ openCanvas, page, home }) => {
    await openCanvas()
    await expect(page.getByText(/Add an image or text node to begin|添加生图或文本节点以开始创作/)).toBeVisible()
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const rows = db.prepare('SELECT path FROM canvases LEFT JOIN canvas_workspaces USING (project_id)').all()
      expect(rows).toEqual([{ path: realpathSync(join(home, 'Documents', 'deepseek-harness', 'default-workspace')) }])
    } finally {
      db.close()
    }
  }, { immediateStartup: true })
})

test('新画布使用普通会话输入框，示例只写入草稿', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await openCanvas()
    const chat = page.locator('main[data-mode] aside [data-conversation-session]')
    await expect(chat).toHaveAttribute('data-conversation-session', /^canvas-.+/)
    const sessionId = await chat.getAttribute('data-conversation-session')
    const card = chat.locator('[data-composer-card]')
    const input = card.locator('[data-composer-input][contenteditable=true]')
    await expect(input).toHaveCount(1)
    const example = chat.getByRole('button', { name: '画一张晨雾中的山谷', exact: true })
    await expect(example).toBeVisible()
    await expect(page.locator('.react-flow__pane')).toBeVisible()
    // 写入语言或主题设置会异步刷新模型目录，期间附件入口会被禁用。启动时指定中文，截图跟随系统配色。
    for (const mode of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: mode })
      await expect(page.locator('html')).toHaveCSS('color-scheme', mode)
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`empty-${mode}.png`) })
    }
    await expect(chat.getByRole('button', { name: /访问模式/ })).toBeEnabled()
    await expect(button('选择知识库')).toHaveCount(0)
    await expect(chat.getByRole('button', { name: /选择模型/ })).toBeEnabled()
    const original = await input.elementHandle()
    const fileInput = card.locator('input[type=file]')
    await expect(fileInput).toBeEnabled()
    await card.getByRole('button', { name: '添加文件或调用指令', exact: true }).click()
    const file = card.getByRole('option', { name: '文件 file', exact: true })
    await expect(file).toBeVisible()
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), file.click()])
    expect(await fileInput.evaluate((node, chosen) => node === chosen, picker.element())).toBe(true)
    await expect(fileInput).toBeEnabled()
    await picker.setFiles({
      name: 'valley.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    const attachment = card.getByRole('group', { name: '待发送附件' }).getByRole('img', { name: 'valley.png', exact: true })
    await expect(attachment).toBeVisible()
    await input.fill('请用水彩风格')
    await example.click()
    await expect(input).toBeFocused()
    await expect(input).toHaveText(/请用水彩风格\s*画一张晨雾中的山谷/)
    await expect(attachment).toBeVisible()
    await button('放大画布').click()
    await expect(attachment).toBeVisible()
    await button('展开对话').click()
    await expect(attachment).toBeVisible()
    expect(await chat.getAttribute('data-conversation-session')).toBe(sessionId)
    expect(await original?.evaluate(node => node.isConnected)).toBe(true)
    await expect(page.locator('[data-row-key^="session:"]')).toHaveCount(0)
    await expect(chat.getByRole('button', { name: '发送消息' })).toBeEnabled()
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('画布首条消息由本地模型回放', async () => {
  await withApp(async ({ openCanvas, page, home }) => {
    await openCanvas()
    const mainSession = () => {
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        return db.prepare('SELECT session_id FROM canvases').get()?.session_id
      } finally {
        db.close()
      }
    }
    const workspace = page.locator('main[data-mode]')
    const composer = workspace.locator('aside [data-composer-input][contenteditable=true]')
    const menu = workspace.locator('[data-composer-overlay]').getByRole('listbox')
    await composer.fill('你 ')
    await composer.press('End')
    await composer.press('/')
    await expect(menu).toBeVisible()
    await composer.press('Escape')
    await expect(menu).toBeHidden()
    await expect(composer).toHaveText('你 /')
    await composer.fill('你')
    await composer.press('End')
    await composer.press('Shift+Enter')
    await composer.pressSequentially('好')
    await expect(composer).toHaveText(/你\s*好/)
    await composer.fill('你好')
    const original = await composer.elementHandle()
    const card = workspace.locator('[data-composer-card]')
    const bounds = await card.boundingBox()
    expect(mainSession()).toBeNull()
    await composer.press('Enter')
    await expect(page.getByText(/已在画布上添加文本节点「(Untitled canvas 1|未命名画布 1)」。/)).toBeVisible()
    expect(mainSession()).toBe(await workspace.locator('[data-conversation-session]').getAttribute('data-conversation-session'))
    expect(await original?.evaluate(input => input.isConnected)).toBe(true)
    await expect.poll(() => card.boundingBox()).toEqual(bounds)
    await composer.fill('你 ')
    await composer.press('End')
    await composer.press('/')
    await expect(menu).toBeVisible()
    await composer.press('Escape')
    await expect(menu).toBeHidden()
    await expect(composer).toHaveText('你 /')

    await workspace.getByRole('button', { name: /^(Enlarge canvas|放大画布)$/ }).click()
    await expect(workspace).toHaveAttribute('data-mode', 'canvas')
    // fill('') sends Delete before Chromium reports the new selection to the editor, which then deletes nothing.
    await composer.press('ControlOrMeta+a')
    await composer.press('Delete')
    await expect(composer).toHaveText('')
    await composer.press('/')
    await expect(menu).toBeVisible()
    await composer.press('Escape')
    await expect(menu).toBeHidden()
    await expect(composer).toHaveText('/')
    await expect(workspace).toHaveAttribute('data-mode', 'canvas')
    await composer.press('Escape')
    await expect(workspace).toHaveAttribute('data-mode', 'docked')
  })
})

test('菜单新建生图节点可撤销，撤销后可继续新建', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.screenshot({ path: test.info().outputPath('menu.png') })
    await page.getByRole('menuitem', { name: /Generate image|生成图片/ }).click()
    const nodes = page.locator('.react-flow__node-image_generation')
    await expect(nodes).toHaveCount(1)
    await page.getByRole('button', { name: /Undo creation|撤销新建/ }).click()
    await expect(nodes).toHaveCount(0)
    await addImageNode(page)
    await expect(nodes).toHaveCount(1)
    await addImageNode(page)
    await expect(nodes).toHaveCount(2)
  })
})

async function dragDividerToEdge(editor: Locator, side: 'left' | 'right') {
  const box = (await editor.boundingBox())!
  const { mouse } = editor.page()
  await editor.getByRole('separator', { name: /Resize conversation|调整对话宽度/ }).hover()
  await mouse.down()
  await mouse.move(box.x + (side === 'left' ? 8 : box.width - 8), box.y + box.height / 2, { steps: 5 })
}

test('对话分隔线支持键盘和双击，拖到两端可放大和关闭画布，窄窗保留唯一草稿', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const editor = page.locator('main[data-mode]')
    const handle = editor.getByRole('separator', { name: /Resize conversation|调整对话宽度/ })
    const draft = editor.locator('aside [data-composer-input][contenteditable=true]')
    await draft.fill('穿过山谷的晨雾')
    const original = await draft.elementHandle()
    const width = () => handle.evaluate(element => element.getBoundingClientRect().left)
    const start = await width()
    await handle.press('ArrowRight')
    await expect.poll(width).toBeCloseTo(start + 20, 0)
    await handle.dblclick()
    await expect.poll(width).toBeCloseTo(start, 0)
    await dragDividerToEdge(editor, 'left')
    await page.mouse.up()
    await expect(editor).toHaveAttribute('data-mode', 'canvas')
    await expect(editor.locator('[data-draft-dock]')).toHaveCount(0)
    await expect(draft).toBeVisible()
    await editor.getByRole('button', { name: /Show conversation|展开对话/ }).click()
    await dragDividerToEdge(editor, 'right')
    await page.mouse.up()
    await expect(editor).toHaveAttribute('data-mode', 'closed')
    await expect(editor.locator('.react-flow')).toBeHidden()
    await editor.getByRole('button', { name: /Open canvas|打开画布/ }).click()
    await expect.poll(width).toBeCloseTo(start, 0)
    await resizeWindow(520, 800)
    await expect(editor).toHaveAttribute('data-mode', 'canvas')
    await expect(handle).toHaveCount(0)
    await expect(draft).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('narrow.png') })
    await editor.getByRole('button', { name: /Show conversation|展开对话/ }).click()
    await expect(editor).toHaveAttribute('data-mode', 'closed')
    await expect(draft).toHaveText('穿过山谷的晨雾')
    expect(await original?.evaluate(input => input.isConnected)).toBe(true)
    await editor.getByRole('button', { name: /Open canvas|打开画布/ }).click()
    await resizeWindow(1024, 768)
    await expect(handle).toBeVisible()
    await expect(editor.getByRole('textbox')).toHaveCount(1)
  })
})

test('普通会话打开画布、放大、关闭再展开，保留回答、草稿、滚动位置和画布视口', async () => {
  const reply = Promise.withResolvers<string>()
  let replying = false
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const { input } = await openFirstSession(page)
    await sendOrdinaryMessage(page, '我想画一张清晨的山谷。', 'Enter')
    await expect(page.locator('[data-message-bubble]').filter({ hasText: '我想画一张清晨的山谷。' })).toHaveCount(1)
    await expect(page.getByText(/山谷的光线渐渐明亮。$/)).toBeVisible()
    await input.fill('保留这份草稿')
    const original = await input.elementHandle()
    const open = page.getByRole('button', { name: /^(Open canvas|打开画布)$/ })
    await open.click()
    const editor = page.locator('[data-ordinary=true][data-mode]')
    await expect(editor).toHaveAttribute('data-mode', 'docked')
    const scroll = editor.locator('[data-conversation-scroll]')
    const flow = editor.locator('.react-flow__viewport')
    await expect(flow).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('ordinary.png') })
    const previous = await flow.elementHandle()
    const transform = await flow.evaluate(element => element.style.transform)
    const overflow = () => scroll.evaluate(element => element.scrollHeight - element.clientHeight)
    await expect.poll(overflow).toBeGreaterThan(200)
    await scroll.evaluate(element => { element.scrollTop = 125 })
    const position = () => scroll.evaluate(element => element.scrollTop)
    await expect.poll(position).toBe(125)
    const bubble = editor.locator('[data-message-bubble]').first()
    await bubble.evaluate(element => { element.style.visibility = 'visible' })
    await editor.getByRole('button', { name: /Enlarge canvas|放大画布/ }).click()
    await expect(bubble).toBeHidden()
    await expect(input).toBeVisible()
    await expect(input).toHaveText('保留这份草稿')
    await editor.getByRole('button', { name: /Show conversation|展开对话/ }).click()
    await expect(bubble).toBeVisible()
    await expect(editor).toHaveAttribute('data-mode', 'docked')
    await expect.poll(position).toBe(125)
    await editor.getByRole('button', { name: /Close canvas|关闭画布/ }).click()
    await expect(flow).toBeHidden()
    await expect.poll(overflow).toBe(0)
    await open.click()
    await expect(flow).toBeVisible()
    await expect(input).toHaveCount(1)
    expect(await original?.evaluate(element => element.isConnected)).toBe(true)
    expect(await previous?.evaluate(element => element.isConnected)).toBe(true)
    await expect(input).toHaveText('保留这份草稿')
    await expect.poll(position).toBe(125)
    expect(await flow.evaluate(element => element.style.transform)).toBe(transform)

    await resizeWindow(1200, 800)
    await expect.poll(overflow).toBeGreaterThan(400)
    const readingTop = (await overflow()) - 100
    await scroll.evaluate((element, top) => { element.scrollTop = top }, readingTop)
    await expect.poll(position).toBe(readingTop)
    await dragDividerToEdge(editor, 'right')
    await expect.poll(overflow).toBeLessThan(readingTop)
    await page.mouse.up()
    await expect(editor).toHaveAttribute('data-mode', 'closed')
    await open.click()
    await expect(editor).toHaveAttribute('data-mode', 'docked')
    await expect.poll(position).toBe(readingTop)

    const width = () => scroll.evaluate(element => element.clientWidth)
    const dockedWidth = await width()
    const roundTrip = async () => {
      await resizeWindow(710, 800)
      await expect(editor).toHaveAttribute('data-mode', 'canvas')
      await resizeWindow(1200, 800)
      await expect(editor).toHaveAttribute('data-mode', 'docked')
      await expect.poll(width).toBe(dockedWidth)
    }
    await roundTrip()
    await expect.poll(position).toBe(readingTop)

    await resizeWindow(1200, 640)
    await editor.getByRole('button', { name: /Close canvas|关闭画布/ }).click()
    await expect.poll(position).toBeGreaterThan(0)
    await scroll.hover()
    await page.mouse.wheel(0, -1000)
    await expect.poll(position).toBe(0)
    await open.click()
    await expect(editor).toHaveAttribute('data-mode', 'docked')
    await expect.poll(position).toBe(0)

    await scroll.evaluate(element => { element.scrollTop = element.scrollHeight })
    const atBottom = () => scroll.evaluate(element => element.scrollTop + element.clientHeight === element.scrollHeight)
    await expect.poll(atBottom).toBe(true)
    await roundTrip()
    await expect.poll(atBottom).toBe(true)

    try {
      await input.press('Enter')
      await expect.poll(() => replying).toBe(true)
      await editor.getByRole('button', { name: /Enlarge canvas|放大画布/ }).click()
      await input.fill('下一条草稿')
      await editor.getByRole('button', { name: /Close canvas|关闭画布/ }).click()
    } finally {
      reply.resolve('远山的轮廓渐渐清晰。')
    }
    await expect(page.getByText('远山的轮廓渐渐清晰。', { exact: true })).toBeVisible()
    await expect(input).toHaveText('下一条草稿')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey ?? '' }, blocks => {
      if (blocks.some(block => block.text?.includes('保留这份草稿'))) {
        replying = true
        return reply.promise
      }
      // Each line wraps in the split pane but fits at full width even without CJK fonts.
      return 'The morning mist lifts as the first sunlight reaches the valley.  \n'.repeat(16) + '山谷的光线渐渐明亮。'
    }),
  })
})

test('普通会话关闭画布后，重新打开助手用 open_canvas 选中的画布', async () => {
  const switchPrompt = '切换到已有的分集画布'
  let targetId: string
  await withApp(async ({ chat, openCanvas, page, prepareSections, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const target = await prepareSections()
    targetId = target.canvasId
    // 同工作区的新会话会复用空白会话，先让分集画布拥有自己的对话。
    await chat('保留这张分集画布')
    await expect(page.getByText('已保留分集画布。', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^(New session|新建会话)$/ }).last().click()
    const editor = page.locator('[data-ordinary=true][data-mode]')
    await sendOrdinaryMessage(page, '先构思山谷草图', 'Enter')
    await expect(page.locator('[data-message-bubble]').filter({ hasText: '先构思山谷草图' })).toHaveCount(1)
    await expect(editor.getByText('先画清晨的山谷。', { exact: true })).toBeVisible()
    const open = editor.getByRole('button', { name: /^(Open canvas|打开画布)$/ })
    await open.click()
    await expect(editor.locator('.react-flow')).toBeVisible()
    const section = editor.locator(`.react-flow__node[data-id="${target.assetsSectionId}"]`)
    await expect(section).toHaveCount(0)
    await editor.getByRole('button', { name: /Close canvas|关闭画布/ }).click()
    await sendOrdinaryMessage(page, switchPrompt, 'Enter')
    await expect(page.locator('[data-message-bubble]').filter({ hasText: switchPrompt })).toHaveCount(1)
    await expect(editor.getByText('已选中分集画布。', { exact: true })).toBeVisible()
    await expect(editor).toHaveAttribute('data-mode', 'closed')
    await open.click()
    await expect(editor.getByRole('heading', { name: /Untitled canvas 1|未命名画布 1/ })).toBeVisible()
    await expect(section).toBeVisible()
  }, {
    asyncProviders: {},
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.text === '保留这张分集画布')) return '已保留分集画布。'
      if (!blocks.some(block => block.text?.includes(switchPrompt))) return '先画清晨的山谷。'
      if (blocks.some(block => block.type === 'tool_result')) return '已选中分集画布。'
      return { name: 'open_canvas', input: { canvasId: targetId } }
    }),
  })
})

test('手动运行生图节点后显示已入库的图片', async () => {
  await withApp(async ({ openCanvas, page, requests, home, resizeWindow }) => {
    await openCanvas()
    const card = await generateImage(page, '画一只猫')
    await expect(page.locator('[data-node-toolbar] a[download]')).toBeVisible()
    const image = card.getByRole('img')
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await generatedThumbnail(image)
    const bar = await page.locator('[data-canvas-dock]').boundingBox()
    const zoom = await page.getByRole('button', { name: /Zoom out|缩小/ }).boundingBox()
    expect(bar && zoom && bar.y + bar.height <= zoom.y).toBe(true)
    await page.screenshot({ path: test.info().outputPath('result.png') })
    await resizeWindow(1024, 677)
    await expect(card.getByTestId('node-version-gallery')).toHaveCount(0)
    await expect.poll(async () => {
      const picture = await image.boundingBox()
      const dock = await page.locator('[data-canvas-dock]').boundingBox()
      const pane = await page.locator('[data-canvas-surface]').boundingBox()
      return picture && dock && pane && picture.y >= pane.y && picture.y + picture.height < dock.y
    }).toBe(true)
    expect(requests).toEqual([recording.request.body])
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const tasks = db.prepare(`SELECT t.status, json_extract(t.origin_json, '$.initiator.author') AS author,
        json_extract(t.origin_json, '$.nodeId') AS node, r.media_id AS media, m.purpose
        FROM gen_tasks t JOIN gen_task_resources r ON t.id = r.task_id JOIN media_objects m ON m.id = r.media_id`).all()
      expect(tasks).toEqual([{
        status: 'succeeded', author: 'person', node: await card.getAttribute('data-id'),
        media: (await image.getAttribute('src'))?.split('/').at(-1), purpose: 'generation_output',
      }])
    } finally {
      db.close()
    }
  })
})

test('右键、双击空白处与「新建节点」按钮打开同一新建菜单，并在点击处新建各类节点', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const menu = page.getByRole('menu', { name: /New node|新建节点/ })
    const items = menu.getByRole('menuitem')
    const kinds = ['image_generation', 'video_generation', 'local_upload', 'audio', 'text', 'node_group', 'flow_group']
    const box = await pane.boundingBox()
    if (!box) throw new Error('canvas pane is not visible')
    const point = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy })
    // Selecting a new node can pan and zoom the viewport to clear its composer.
    const viewport = page.locator('.react-flow__viewport')
    const expectCenteredAt = async (selector: string, at: { x: number; y: number }) => {
      const node = page.locator(selector)
      await expect(node).toBeVisible()
      const center = await canvasPoint(node)
      expect(Math.abs(center.x - at.x)).toBeLessThan(3)
      expect(Math.abs(center.y - at.y)).toBeLessThan(3)
    }

    const video = point(0.3, 0.35)
    const videoCenter = await canvasPoint(viewport, video)
    await page.mouse.dblclick(video.x, video.y)
    await expect(items).toHaveCount(kinds.length)
    expect(await items.evaluateAll(elements => elements.map(element => element.getAttribute('data-node-kind')))).toEqual(kinds)
    const menuBox = await menu.boundingBox()
    expect(menuBox && Math.abs(menuBox.x - video.x) < 16 && menuBox.y <= video.y && video.y <= menuBox.y + menuBox.height).toBe(true)
    await page.screenshot({ path: test.info().outputPath('add-menu-double-click.png') })
    await menu.getByRole('menuitem', { name: /Generate video|生成视频/ }).click()
    await expect(menu).toBeHidden()
    await expectCenteredAt('.react-flow__node-video_generation', videoCenter)
    await expect(page.locator('.react-flow__node-video_generation.selected')).toHaveCount(1)

    await page.mouse.click(box.x + box.width * 0.04, box.y + box.height * 0.6)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    const text = point(0.82, 0.35)
    const textCenter = await canvasPoint(viewport, text)
    await page.mouse.click(text.x, text.y, { button: 'right' })
    await expect(items).toHaveCount(kinds.length)
    await menu.getByRole('menuitem', { name: /^(Text|文本)/ }).click()
    await expectCenteredAt('.react-flow__node-text', textCenter)

    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const picker = page.waitForEvent('filechooser')
    await expect(items).toHaveCount(kinds.length)
    await menu.getByRole('menuitem', { name: /Local upload|本地上传/ }).click()
    await (await picker).setFiles({ name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') })
    const upload = page.locator('.react-flow__node-local_upload.selected')
    await expect(upload).toHaveCount(1)
    await expect.poll(() => upload.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)

    // Keep the double click clear of both the square upload preview and its selection bar.
    await pane.dblclick({ position: { x: box.width * 0.08, y: box.height * 0.83 } })
    await menu.getByRole('menuitem', { name: /Flow group|流程组/ }).click()
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(1)
    await expect(page.locator('.react-flow__node-image_generation')).toHaveCount(0)
    await expect(page.locator('[data-sync="synced"]')).toHaveCount(1)
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await menu.getByRole('menuitem', { name: /Node group|节点组/ }).click()
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(1)
    await expect(page.locator('.react-flow__node-text')).toHaveCount(1)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: test.info().outputPath('add-menu-created.png') })

    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(0)
    await expect(page.locator('.react-flow__node-text')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(0)
    await expect(page.locator('.react-flow__node-image_generation')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(1)
  })
})

test('画布编辑页左侧对话、右侧画布：导航完全收起，宽度可拖动并在重启后保留，助手写入时保留视口', async () => {
  await withApp(async ({ openCanvas, reopenCanvas, chat, page, resizeWindow, restart }) => {
    await resizeWindow(1440, 900)
    const frame = page.locator('[data-sidebar-collapsed]')
    await expect(frame).toHaveCount(0)
    await openCanvas()
    await expect(frame).toHaveCount(1)
    await expect(page.locator('[data-sidebar-rail]')).toHaveCount(0)
    const editor = page.locator('main[data-mode]')
    const conversation = editor.getByRole('complementary', { name: /^(Conversation|对话)$/ })
    const canvas = editor.locator('.react-flow')
    await expect.poll(async () => (await editor.boundingBox())?.x).toBe(0)
    const editorBox = (await editor.boundingBox())!
    let conversationBox = (await conversation.boundingBox())!
    const canvasBox = (await canvas.boundingBox())!
    expect(conversationBox.x).toBeLessThan(canvasBox.x)
    expect(conversationBox.width / editorBox.width).toBeGreaterThan(0.3)
    expect(conversationBox.width / editorBox.width).toBeLessThan(0.36)
    await expect(page.getByRole('button', { name: /^(New node|新建节点)$/ })).toBeInViewport({ ratio: 1 })
    // Nodes are added from the canvas; the top bar has no text entry.
    await expect(page.getByRole('button', { name: /^(Add text|添加文本)$/ })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('layout-1440.png') })

    // Pan the empty canvas so the flow origin, where the Agent places its node, lies above and left of the view.
    const start = { x: canvasBox.x + canvasBox.width * 0.8, y: canvasBox.y + canvasBox.height * 0.8 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(start.x - 800, start.y - 600, { steps: 8 })
    await page.mouse.up({ button: 'middle' })
    const viewport = canvas.locator('.react-flow__viewport')
    await expect.poll(async () => (await viewport.boundingBox())!.x).toBeLessThan(canvasBox.x - 700)
    const transform = await viewport.evaluate(element => element.style.transform)
    await chat('在画布上添加文本节点「黄昏街景」')
    await expect(page.getByText(/已在画布上添加文本节点/).first()).toBeVisible()
    expect(await viewport.evaluate(element => element.style.transform)).toBe(transform)
    await editor.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expectInsideCanvas(page, canvas.locator('.react-flow__node').filter({ hasText: '黄昏街景' }))

    const input = editor.locator('[data-composer-input]')
    await input.fill('在街角加一盏灯')
    await editor.getByRole('button', { name: /^(Enlarge canvas|放大画布)$/ }).click()
    await expect(input).toHaveText('在街角加一盏灯')
    await expect(input).toBeVisible()
    expect((await canvas.boundingBox())!.width).toBeGreaterThan(editorBox.width * 0.9)
    await page.screenshot({ path: test.info().outputPath('layout-enlarged.png') })
    await editor.getByRole('button', { name: /^(Show conversation|展开对话)$/ }).click()
    await expect(editor).toHaveAttribute('data-mode', 'docked')
    await expect(input).toHaveText('在街角加一盏灯')

    const handle = editor.getByRole('separator', { name: /^(Resize conversation|调整对话宽度)$/ })
    const handleBox = (await handle.boundingBox())!
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(handleBox.x + 300, handleBox.y + handleBox.height / 2, { steps: 6 })
    await page.mouse.up()
    conversationBox = (await conversation.boundingBox())!
    expect(conversationBox.width).toBe(640)
    const widened = (await handle.boundingBox())!
    await page.mouse.move(widened.x + widened.width / 2, widened.y + widened.height / 2)
    await page.mouse.down()
    await page.mouse.move(widened.x + widened.width / 2 - 100, widened.y + widened.height / 2, { steps: 4 })
    await page.mouse.up()
    const saved = (await conversation.boundingBox())!.width
    expect(saved / editorBox.width).toBeGreaterThan(0.36)
    expect(saved / editorBox.width).toBeLessThan(0.44)
    await page.screenshot({ path: test.info().outputPath('layout-resized.png') })
    await page.waitForTimeout(500)

    const next = await restart()
    await resizeWindow(1440, 900)
    await reopenCanvas()
    const restored = next.getByRole('complementary', { name: /^(Conversation|对话)$/ })
    await expect.poll(async () => Math.round((await restored.boundingBox())?.width ?? 0)).toBe(Math.round(saved))
  })
})

/**
 * Reproduce the desktop preload markers on Linux so each native title bar layout runs in CI.
 */
for (const chrome of ['native', 'darwin', 'windows'] as const) {
  test(`画布编辑页隐藏导航，展开后可用设置，离开时尊重手动选择（${chrome}）`, async () => {
    await withApp(async ({ openCanvas, page, resizeWindow }) => {
      await page.evaluate((mode) => {
        const root = document.documentElement
        if (mode === 'darwin') root.dataset.platform = 'darwin'
        if (mode === 'windows') {
          root.dataset.windowsTitlebar = ''
          root.style.setProperty('--dsh-windows-titlebar-height', '40px')
        }
      }, chrome)
      await resizeWindow(1440, 900)
      await openCanvas()
      const editor = page.locator('main[data-mode]')
      const home = editor.getByRole('button', { name: /^(Your canvases|你的画布)$/u })
      const settings = page.getByRole('button', { name: /^(Settings|设置)$/u })
      await home.click()
      await expect(settings).toBeVisible()
      await openCanvas()
      for (const width of [1440, 1024, 768, 520]) {
        await resizeWindow(width, 900)
        await expect(page.locator('[data-sidebar-rail]')).toHaveCount(0)
        await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
        await expect.poll(async () => (await editor.boundingBox())?.x).toBe(0)
        await expect(settings).toBeHidden()
        if (chrome === 'darwin') {
          const strip = page.locator('[data-global-panel] [data-window-drag][aria-hidden=true]')
          await expect(strip).toHaveCSS('height', '48px')
          expect((await strip.boundingBox())?.y).toBe(0)
          await expect(strip).toHaveCSS('-webkit-app-region', 'drag')
          await expect(home).toHaveCSS('-webkit-app-region', 'no-drag')
        }
        if (width === 1440 || width === 520) {
          for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme })
            await page.mouse.move(1, 1)
            await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`editor-${chrome}-${String(width)}-${colorScheme}.png`) })
          }
        }
        const dialog = await openSettings(page)
        await expect(dialog).toBeVisible()
        if (chrome === 'darwin') await expect(dialog.locator(':scope > [data-window-drag]')).toHaveCSS('-webkit-app-region', 'drag')
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        if (await page.locator('[data-sidebar-collapsed]').count() === 0) await page.locator('[data-sidebar-toggle]').click()
      }
      await resizeWindow(1440, 900)
      await home.click()
      await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
      await expandSidebar(page)
      await expect(settings).toBeVisible()
    })
  })
}

test('全选后删除两个节点，撤销恢复节点与连线，重做再次删除', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const nodes = page.locator('.react-flow__node-text')
    const edges = page.locator('.react-flow__edge')
    const newNode = page.getByRole('button', { name: /New node|新建节点/ })
    // The mirror can render an edit before the Host reply enables keyboard commands.
    const press = async (key: string) => {
      await expect(newNode).toBeEnabled()
      await page.keyboard.press(key)
    }
    const box = await pane.boundingBox()
    if (!box) throw new Error('Canvas pane is not visible')
    for (const [index, fraction] of [0.24, 0.72].entries()) {
      await page.mouse.dblclick(box.x + box.width * fraction, box.y + box.height * 0.4)
      await page.getByRole('menuitem', { name: /^(Text|文本)/ }).click()
      await expect(nodes).toHaveCount(index + 1)
      await expect(newNode).toBeEnabled()
    }
    await expect(nodes).toHaveCount(2)
    const source = nodes.first().locator('[data-handle-id="output"]')
    const target = nodes.last().locator('[data-handle-id="input"]')
    await pane.click({ position: { x: 32, y: 100 } })
    // The port label moves on hover. Use click-to-connect to set up the reference.
    await source.dispatchEvent('click')
    await expect(source).toHaveClass(/clickconnecting/)
    await target.dispatchEvent('click')
    await expect(edges).toHaveCount(1)
    const card = nodes.first()
    const original = await card.boundingBox()
    if (!original) throw new Error('Missing text node')
    const y = async () => (await card.boundingBox())?.y
    await page.mouse.move(original.x + 30, original.y + 12)
    await page.mouse.down()
    await page.mouse.move(original.x + 30, original.y + 162, { steps: 12 })
    await page.mouse.up()
    await expect.poll(y).toBeGreaterThan(original.y + 100)
    const movedY = await y()
    await page.locator('[data-layout-controls]').getByRole('button', { name: /^(Undo|撤销)$/ }).click()
    await expect.poll(y).toBeCloseTo(original.y, 0)
    await press('ControlOrMeta+Shift+z')
    await expect.poll(y).toBe(movedY)
    await expect(edges).toHaveCount(1)
    await pane.click({ position: { x: 32, y: 100 } })
    await press('ControlOrMeta+a')
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2)
    await expect(page.locator('[data-selection-bounds]')).toBeVisible()
    await press('Delete')
    await expect(nodes).toHaveCount(0)
    await expect(edges).toHaveCount(0)
    await press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(2)
    await expect(edges).toHaveCount(1)
    await press('ControlOrMeta+Shift+z')
    await expect(nodes).toHaveCount(0)
    await press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(2)
    await expect(edges).toHaveCount(1)
    await nodes.first().click({ button: 'right', position: { x: 30, y: 12 } })
    const remove = page.getByRole('menuitem', { name: /Delete|删除/ })
    await expect(remove).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('delete-menu.png') })
    await remove.click()
    await expect(nodes).toHaveCount(1)
    await expect(edges).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('delete-feedback.png') })
    await page.locator('[data-canvas-surface]').getByRole('button', { name: /^(Undo|撤销)$/ }).click()
    await expect(edges).toHaveCount(1)
  })
})

test('拖入 PNG、MP4 并下载原件，粘贴音频后可撤销', async () => {
  await withApp(async ({ openCanvas, page, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const bounds = await pane.boundingBox()
    if (!bounds) throw new Error('Canvas unavailable')
    const files = [
      { name: 'scene.png', type: 'image/png', bytes: MOCK_PNG_BASE64.scene, x: 0.22 },
      { name: 'shot.mp4', type: 'video/mp4', bytes: (await readFile(SAMPLE_SHOT_MP4_PATH)).toString('base64'), x: 0.78 },
    ]
    for (const file of files) {
      const clientX = Math.round(bounds.x + bounds.width * file.x)
      const clientY = Math.round(bounds.y + bounds.height * 0.35)
      await pane.evaluate((element, data) => {
        const transfer = new DataTransfer()
        const bytes = Uint8Array.from(atob(data.bytes), char => char.charCodeAt(0))
        transfer.items.add(new File([bytes], data.name, { type: data.type }))
        element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer,
          clientX: data.clientX, clientY: data.clientY }))
      }, { ...file, clientX, clientY })
      const node = page.locator('.react-flow__node-local_upload').filter({ hasText: file.name })
      await expect(node.locator(`article [data-media-kind="${file.type.split('/')[0]}"]`)).toBeVisible()
      const box = await node.boundingBox()
      expect(box && Math.abs(box.x + box.width / 2 - clientX)).toBeLessThan(5)
      expect(box && Math.abs(box.y + box.height / 2 - clientY)).toBeLessThan(5)
    }
    await expect.poll(() => page.locator('.react-flow__node-local_upload video').evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(128)
    await expect.poll(() => page.locator('.react-flow__node-local_upload img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await page.locator('.react-flow__node-local_upload').filter({ hasText: 'scene.png' }).locator('footer').click()
    await page.locator('[data-node-toolbar] a[download="scene.png"]').click()
    await expect.poll(() => readFile(join(home, 'download.png'), 'base64').catch(() => ''), { timeout: 8000 }).toEqual(files[0]!.bytes)
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.74)
    await page.evaluate(() => {
      const transfer = new DataTransfer()
      const wav = Uint8Array.from(atob('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='), c => c.charCodeAt(0))
      transfer.items.add(new File([wav], 'sound.wav', { type: 'audio/wav' }))
      document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
    })
    const audio = page.locator('.react-flow__node-local_upload audio')
    await expect(page.locator('.react-flow__node-local_upload [data-audio-player]')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('media-import.png') })
    await page.keyboard.press('Control+z')
    await expect(audio).toHaveCount(0)
    await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(2)
  }, { mediaImport: true })
})

for (const kind of ['image_generation', 'video_generation']) {
  test(`节点只有一个输入点，拖回自身时提示不可连接 ${kind}`, async () => {
    await withApp(async ({ openCanvas, page }) => {
      await openCanvas()
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      await page.locator(`[data-node-kind="${kind}"]`).click()
      await page.locator('.react-flow__pane').click({ position: { x: 24, y: 100 } })
      const inputs = page.locator('[data-side="target"]')
      await expect(inputs).toHaveCount(1)
      await expect(page.locator('[data-side="source"]')).toHaveCount(1)
      await beginConnection(page.locator('[data-handle-id="output"]'))
      for (const offset of [-18, -30]) {
        await moveToHandle(inputs, offset)
        await expect(inputs).toHaveClass(/connectingto/)
        await expect(page.locator('.react-flow__connection path[data-invalid]')).toHaveAttribute('data-invalid', 'true')
      }
      await page.mouse.up()
      await expect(page.locator('.react-flow__edge')).toHaveCount(0)
    })
  })
}

/** Measure the pointer or node center in canvas coordinates before the composer can pan again. */
function canvasPoint(target: Locator, pointer?: { x: number; y: number }) {
  return target.evaluate((element, point) => {
    const viewport = element.closest('.react-flow__viewport')
    if (!viewport) throw new Error('Missing canvas viewport')
    const origin = viewport.getBoundingClientRect()
    const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a
    const box = element.getBoundingClientRect()
    const { x, y } = point ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    return { x: (x - origin.x) / zoom, y: (y - origin.y) / zoom }
  }, pointer)
}

test('从生图输出拖到空白处新建生视频，首帧连线与节点一起撤销', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    // Leave room for a second card on the same row, including both ports.
    const percent = page.getByRole('button', { name: /Zoom percentage|缩放百分比/ })
    await percent.click()
    const inputZoom = page.getByRole('spinbutton', { name: /Zoom percentage|缩放百分比/ })
    await inputZoom.fill('65')
    await inputZoom.press('Enter')
    await expect(percent).toHaveText('65%')
    const pane = await page.locator('.react-flow__pane').boundingBox()
    if (!pane) throw new Error('Canvas pane is not visible')
    const y = pane.y + pane.height * 0.4
    await page.mouse.dblclick(pane.x + pane.width * 0.22, y)
    await page.locator('[data-node-kind="image_generation"]').click()
    const source = page.locator('.react-flow__node-image_generation [data-handle-id="output"]')
    await expect(source).toBeVisible()
    await page.mouse.click(pane.x + 24, pane.y + pane.height * 0.7)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    const sourceBox = await page.locator('.react-flow__node-image_generation').boundingBox()
    if (!sourceBox) throw new Error('Image node is not visible')
    const dropX = sourceBox.x + sourceBox.width * 1.5
    const drag = async () => {
      expect(await page.evaluate(({ x, y }) =>
        document.elementFromPoint(x, y)?.classList.contains('react-flow__pane'), { x: dropX, y })).toBe(true)
      await beginConnection(source)
      await page.mouse.move(dropX, y, { steps: 16 })
      const drop = await canvasPoint(source, { x: dropX, y })
      await page.mouse.up()
      return drop
    }
    await drag()
    const menu = page.locator('[data-canvas-add-menu]')
    await expect(menu.getByRole('menuitem')).toHaveCount(2)
    await expect(menu.locator('[data-node-kind="image_generation"]')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.locator('[data-node-kind="video_generation"]')).toBeFocused()
    await page.screenshot({ path: test.info().outputPath('downstream-menu.png') })
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(page.locator('.react-flow__node')).toHaveCount(1)
    const drop = await drag()
    await menu.locator('[data-node-kind="video_generation"]').click()
    const video = page.locator('.react-flow__node-video_generation')
    const edge = page.locator('[data-edge-slot="firstFrame"]')
    await expect(video).toHaveCount(1)
    await expect(edge).toHaveCount(1)
    await page.mouse.click(pane.x + 24, pane.y + pane.height * 0.7)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    const center = await canvasPoint(video)
    const input = await canvasPoint(video.locator('[data-handle-id="input"]'))
    const output = await canvasPoint(source)
    // Both ports have a 36px hit radius and sit 18px outside the card.
    expect(input.x - output.x).toBeGreaterThanOrEqual(108)
    expect(center.x).toBeGreaterThan(drop.x)
    expect(Math.abs(center.y - drop.y)).toBeLessThan(3)
    await page.screenshot({ path: test.info().outputPath('downstream-video.png') })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(video).toHaveCount(0)
    await expect(edge).toHaveCount(0)
    await expect(source).toBeVisible()
  })
})

/** A split resize can move the canvas between Playwright calls. Read all edges in one layout. */
async function expectCanvasOverlays(controls: Locator, expected: { dock: boolean; minimap: boolean }) {
  const { canvas, panel, viewport, mapBottom, composerTop } = await controls.evaluate(element => {
    const surface = element.closest('[data-canvas-surface]')
    if (!surface) throw new Error('Missing canvas surface')
    const edges = (node: Element) => {
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return { left, right, top, bottom }
    }
    const dock = surface.querySelector('[data-canvas-dock]')
    return {
      canvas: edges(surface),
      panel: dock && edges(dock),
      viewport: edges(element),
      mapBottom: surface.querySelector('.react-flow__minimap')?.getBoundingClientRect().bottom,
      composerTop: surface.closest('main[data-mode]')?.querySelector('[data-composer-seat]')?.getBoundingClientRect().top,
    }
  })
  if (expected.dock) {
    if (!panel) throw new Error('Missing dock')
    expect(panel.left).toBeGreaterThan(canvas.left)
    expect(panel.right).toBeLessThan(canvas.right)
    expect(panel.bottom).toBeLessThan(viewport.top)
    if (expected.minimap) expect(mapBottom).toBeLessThan(panel.top)
  } else {
    expect(composerTop).toBeGreaterThanOrEqual(viewport.bottom)
  }
  if (expected.minimap) expect(mapBottom).toBeLessThan(viewport.top)
}

async function expectWholeParameters(dock: Locator) {
  const parameters = dock.locator('[data-param-section="basic"]')
  await expect(parameters.locator(':scope > *').first()).toBeVisible()
  await expect.poll(() => parameters.evaluate(section => {
    if (section.scrollWidth > section.clientWidth) return false
    const toolbar = section.parentElement!.getBoundingClientRect()
    return Array.from(section.children).every(control => {
      const rect = control.getBoundingClientRect()
      const center = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return rect.left >= toolbar.left && rect.right <= toolbar.right && control.contains(center)
    })
  })).toBe(true)
}

for (const language of ['zh', 'en'] as const) {
  test(`图片与视频基础参数随可用宽度换行（${language}）`, async () => {
    await withApp(async ({ page, openCanvas, resizeWindow }) => {
      await resizeWindow(1440, 900)
      await openCanvas()
      const dock = page.getByTestId('generation-composer')
      for (const kind of ['image', 'video']) {
        await page.getByRole('button', { name: /New node|新建节点/ }).click()
        await page.locator(`[data-node-kind="${kind}_generation"]`).click()
        await expect(dock).toHaveAttribute('data-node-type', kind + '_generation')
        if (kind === 'video') {
          await dock.locator('[data-video-mode="references"]').click()
          await dock.locator('[data-slot="referenceImages"]').click()
        }
        const prompt = dock.getByLabel(/^(Prompt|提示词)$/)
        const estimate = dock.getByText(/^(Est\.|预计) /)
        for (const hasImage of [false, true]) {
          if (hasImage) {
            const slot = dock.locator(kind === 'image' ? '[data-media-slot="inputImages"]' : '[data-media-slot="referenceImages"]')
            await slot.locator('input[type=file]').setInputFiles({
              name: 'sea.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
            })
            await expect(slot.locator('img')).toBeVisible()
          }
          for (const quoted of [false, true]) {
            await prompt.fill(quoted ? (language === 'zh' ? '清晨的海岸与灯塔' : 'A lighthouse at dawn') : '')
            if (quoted) await expect(estimate).toBeVisible()
            else await expect(estimate).toHaveCount(0)
            for (const [width, height] of [[1440, 900], [1024, 720]] as const) {
              await resizeWindow(width, height)
              await expectWholeParameters(dock)
              if (hasImage && quoted) {
                await page.mouse.move(100, 300)
                const name = `${language}-${kind}-${width}`
                await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
                if (language === 'zh' && kind === 'image' && width === 1440) {
                  await page.emulateMedia({ colorScheme: 'dark' })
                  await expectWholeParameters(dock)
                  await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '-dark.png') })
                  await page.emulateMedia({ colorScheme: 'light' })
                }
              }
            }
          }
        }
      }
      if (language === 'en') {
        await expandSidebar(page)
        const label = page.getByText('Automations', { exact: true })
        await expect(label).toBeVisible()
        await expect.poll(() => label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        await expectWholeParameters(dock)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath('sidebar-en.png') })
      }
    }, { mediaImport: true, asyncProviders: {}, patch: `- id: locale\n  config:\n    preference: ${language}\n` })
  })
}

test('生视频停靠面板避开对话和视口控件，按钮下沿可命中', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="video_generation"]').click()
    const dock = page.locator('[data-canvas-dock]')
    const toggle = page.getByRole('button', { name: /Minimap|小地图/ })
    const controls = toggle.locator('..')
    for (const [width, height, collapse] of [[1600, 900, false], [1050, 600, false], [810, 720, false], [810, 600, false], [1440, 900, true]] as const) {
      await resizeWindow(width, height)
      if (width === 810) {
        const handle = page.getByRole('separator', { name: /^(Resize conversation|调整对话宽度)$/ })
        await handle.hover()
        await page.mouse.down()
        const box = await handle.boundingBox()
        if (!box) throw new Error('Missing conversation divider')
        await page.mouse.move(width - 120, box.y + box.height / 2, { steps: 6 })
        await page.mouse.up()
        await expect.poll(async () => (await dock.boundingBox())?.width).toBeLessThan(430)
      }
      if (collapse) await page.getByRole('button', { name: /^(Enlarge canvas|放大画布)$/ }).click()
      await expect(dock).toBeVisible()
      await expectCanvasOverlays(controls, { dock: true, minimap: false })
      for (const button of [dock.getByTestId('node-run-button'), dock.locator('[data-action="reference-agent"]')]) {
        expect(await button.evaluate(element => {
          const rect = element.getBoundingClientRect()
          return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 4))
        })).toBe(true)
      }
      await toggle.click()
      const map = page.locator('.react-flow__minimap')
      await expect(map).toBeVisible()
      await expectCanvasOverlays(controls, { dock: true, minimap: true })
      await map.click({ trial: true })
      await page.screenshot({ path: test.info().outputPath(`video-selection-${width}-${height}.png`) })
      await toggle.click()
    }
  })
})

test('生图选中和取消选中时小地图与视口控件均可点击', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="image_generation"]').click()
    const toggle = page.getByRole('button', { name: /Minimap|小地图/ })
    const map = page.locator('.react-flow__minimap')
    const dock = page.locator('[data-canvas-dock]')
    for (const selected of [true, false]) {
      if (!selected) {
        await page.getByRole('button', { name: /^(Enlarge canvas|放大画布)$/ }).click()
        await page.locator('.react-flow__pane').click({ position: { x: 24, y: 100 } })
      }
      await expect(dock.getByTestId('generation-composer')).toHaveCount(selected ? 1 : 0)
      await expect(page.locator('[data-draft-dock]')).toHaveCount(0)
      for (const [width, height] of [[1440, 900], [1050, 720]] as const) {
        await resizeWindow(width, height)
        await toggle.click()
        await expect(map).toBeVisible()
        await expectCanvasOverlays(toggle.locator('..'), { dock: selected, minimap: true })
        await map.click({ trial: true })
        await page.screenshot({ path: test.info().outputPath(`map-${width}-${selected}.png`) })
        await toggle.click()
      }
    }
  })
})

test('视口导航支持框选、空格平移、小地图和键盘缩放', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const modifier = process.platform === 'darwin' ? '⌘' : 'Ctrl'
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const nodes = page.locator('.react-flow__node-text')
    const box = await pane.boundingBox()
    if (!box) throw new Error('Missing canvas')
    for (const [index, fraction] of [0.24, 0.72].entries()) {
      await page.mouse.dblclick(box.x + box.width * fraction, box.y + box.height * 0.4)
      await page.getByRole('menuitem', { name: /^(Text|文本)/ }).click()
      await expect(nodes).toHaveCount(index + 1)
      await expect(page.getByRole('button', { name: /New node|新建节点/ })).toBeEnabled()
    }
    const drag = async (dx: number, dy: number) => {
      await page.mouse.move(box.x + 24, box.y + 100)
      await page.mouse.down()
      await page.mouse.move(box.x + 24 + dx, box.y + 100 + dy, { steps: 12 })
      await page.mouse.up()
    }
    await pane.click({ position: { x: 24, y: 100 } })
    const x = async () => (await nodes.first().boundingBox())?.x ?? 0
    const before = await x()
    await page.keyboard.down('Space')
    await drag(42, 12)
    await page.keyboard.up('Space')
    await expect.poll(x).toBeGreaterThan(before + 30)
    const selected = page.locator('.react-flow__node.selected')
    for (const key of ['Shift', 'ControlOrMeta']) {
      await nodes.last().click({ position: { x: 30, y: 12 } })
      await expect(selected).toHaveCount(1)
      await page.keyboard.down(key)
      await drag(box.width * 0.4, box.height * 0.5)
      await page.keyboard.up(key)
      await expect(selected).toHaveCount(2)
      await page.keyboard.press('Escape')
      await expect(selected).toHaveCount(0)
      await nodes.first().click({ position: { x: 30, y: 12 } })
      await nodes.last().click({ position: { x: 30, y: 12 }, modifiers: [key === 'Shift' ? 'Shift' : 'ControlOrMeta'] })
      await expect(selected).toHaveCount(2)
      await pane.click({ position: { x: 24, y: 100 } })
      await expect(selected).toHaveCount(0)
    }
    await drag(box.width - 60, box.height * 0.5)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2)
    const map = page.getByRole('button', { name: /Minimap|小地图/ })
    await map.click()
    const dots = page.locator('.react-flow__minimap-node')
    await expect(dots).toHaveCount(2)
    const mapBox = await page.locator('.react-flow__minimap').boundingBox()
    const actions = await page.locator('[data-canvas-selection-bar]').boundingBox()
    expect(mapBox && actions && mapBox.y + mapBox.height < actions.y).toBe(true)
    await page.screenshot({ path: test.info().outputPath('map.png') })
    await map.click()
    await expect(dots).toHaveCount(0)
    const percent = page.getByRole('button', { name: /Zoom percentage|缩放百分比/ })
    await percent.click()
    const input = page.getByRole('spinbutton', { name: /Zoom percentage|缩放百分比/ })
    await input.fill('150')
    await input.press('Enter')
    await expect(percent).toHaveText('150%')
    await page.keyboard.press('ControlOrMeta+=')
    await expect(percent).toHaveText('180%')
    await page.keyboard.press('ControlOrMeta+-')
    await expect(percent).toHaveText('150%')
    await page.keyboard.press('Shift+f')
    await expect(percent).toHaveText(/^([1-9]?[0-9]|100)%$/)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ path: test.info().outputPath(colorScheme + '.png') })
    }
    await page.getByRole('button', { name: /Keyboard shortcuts|快捷键说明/ }).click()
    const guide = page.getByRole('dialog', { name: /Shortcuts and canvas gestures|快捷键与画布操作/ })
    await expect(guide.getByText(/Click the zoom percentage|点击缩放百分比/)).toBeVisible()
    await expect(guide.locator('h3')).toHaveCount(4)
    await expect(guide.locator('dt')).toHaveCount(27)
    for (const [action, key] of [
      [/^(Select all nodes|全选节点)$/, 'A'],
      [/^(Copy|复制)$/, 'C'],
      [/^(Paste nodes or media|粘贴节点或素材)$/, 'V'],
    ] as const) {
      const row = guide.locator('dt', { hasText: action }).locator('+ dd')
      await expect(row.locator('kbd')).toHaveText([modifier, key])
    }
    await expect(guide.locator('kbd')).toHaveText([
      'Space', modifier, modifier, '+', modifier, '−', '⇧', 'F',
      modifier, '⇧', modifier, '⇧', modifier, 'A', 'Esc',
      modifier, 'Z', modifier, '⇧', 'Z', modifier, 'C', modifier, 'V', modifier, 'D',
      'Backspace', 'Delete', 'Enter', '⇧', 'Enter', '/', 'Esc',
    ])
    await page.screenshot({ path: test.info().outputPath('guide.png') })
    await page.keyboard.press('Escape')
    await expect(guide).toBeHidden()
    await page.mouse.move(box.x + 80, box.y + 160)
    const originalZoom = await percent.innerText()
    await page.keyboard.down('ControlOrMeta')
    await page.mouse.wheel(0, -60)
    await page.keyboard.up('ControlOrMeta')
    await expect(percent).not.toHaveText(originalZoom)
    const ready = page.getByRole('button', { name: /New node|新建节点/ })
    await page.keyboard.press('ControlOrMeta+a')
    await expect(selected).toHaveCount(2)
    await page.keyboard.press('Backspace')
    await expect(nodes).toHaveCount(0)
    await expect(ready).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(2)
    await expect(ready).toBeEnabled()
    await page.keyboard.press('Control+y')
    await expect(nodes).toHaveCount(0)
  })
})

test('大图概览框选松手保留选区，单击空白处后 Delete 不删除节点', async () => {
  const prompt = '添加 101 个文本节点'
  const nodes = Array.from({ length: 101 }, (_, index) => ({ title: String(index), text: String(index) }))
  await withApp(async ({ openCanvas, page, chat }) => {
    await openCanvas()
    await chat(prompt)
    await expect(page.getByText('已添加全部节点', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Zoom percentage|缩放百分比/ }).click()
    await page.getByRole('button', { name: '10%', exact: true }).click()
    await page.getByRole('button', { name: /Minimap|小地图/ }).click()
    const dots = page.getByRole('img', { name: /Minimap|小地图/ }).locator('rect')
    await expect(dots).toHaveCount(nodes.length)
    const pane = page.locator('.react-flow__pane')
    const box = await pane.boundingBox()
    if (!box) throw new Error('Missing canvas')
    await page.mouse.move(box.x + 24, box.y + 100)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 60, box.y + box.height * 0.75, { steps: 12 })
    await page.mouse.up()
    const selection = page.locator('[data-canvas-selection-bar]')
    await expect(selection).toBeVisible()
    expect(Number(await selection.getAttribute('data-selected-count'))).toBeLessThan(nodes.length)
    await page.screenshot({ path: test.info().outputPath('overview-selected.png') })
    await pane.click({ position: { x: 32, y: 72 } })
    await expect(selection).toHaveCount(0)
    await page.keyboard.press('Delete')
    await page.screenshot({ path: test.info().outputPath('overview-cleared.png') })
    await page.keyboard.press('ControlOrMeta+a')
    await expect(selection).toHaveAttribute('data-selected-count', String(nodes.length))
    await expect(dots).toHaveCount(nodes.length)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey ?? '' }, blocks => {
      if (blocks.some(block => block.type === 'tool_result')) return '已添加全部节点'
      if (blocks.some(block => block.text?.includes(prompt))) return { name: 'canvas_add_nodes', input: { nodes } }
      return options.defaultReply
    }),
  })
})

test('节点工具条与快捷键复制参数、错位粘贴，撤销后可再创建副本', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const box = (await pane.boundingBox())!
    await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height * 0.48)
    await page.getByRole('menuitem', { name: /Generate image|生成图片/ }).click()
    const nodes = page.locator('.react-flow__node-image_generation')
    const toolbar = page.locator('[data-node-toolbar]')
    const prompt = page.getByTestId('generation-composer').locator('textarea').first()
    const run = page.getByTestId('node-run-button')
    await expect(run).toBeDisabled()
    await prompt.fill('雨后街道，远处有一盏暖黄色的路灯')
    await prompt.press('ControlOrMeta+a')
    await prompt.press('ControlOrMeta+c')
    await prompt.press('ControlOrMeta+v')
    await expect(nodes).toHaveCount(1)
    await expect(run).toBeEnabled()
    const quality = page.locator('[data-param-key="quality"] select')
    await quality.selectOption('high')
    await nodes.click({ position: { x: 18, y: 18 } })
    const originalId = await nodes.getAttribute('data-id')
    expect(originalId).toBeTruthy()
    // The mirror can add the copy one render before selection and viewport follow it.
    const selected = page.locator(`.react-flow__node-image_generation.selected:not([data-id="${originalId}"])`)
    async function expectSelectedCopy() {
      await expect(nodes).toHaveCount(2)
      await expectInsideCanvas(page, selected)
      await expect(toolbar).toHaveAttribute('data-node-toolbar', (await selected.getAttribute('data-id'))!)
      await expectInsideCanvas(page, toolbar)
      await expect.poll(async () => {
        const card = await selected.boundingBox()
        const dock = await page.locator('[data-canvas-dock]').boundingBox()
        return card !== null && dock !== null && card.y + card.height <= dock.y
      }).toBe(true)
    }
    await page.keyboard.press('ControlOrMeta+c')
    await page.keyboard.press('ControlOrMeta+v')
    await expectSelectedCopy()
    await expect(selected).toContainText(/No image output yet|暂无图片输出/)
    await expect(prompt).toHaveValue('雨后街道，远处有一盏暖黄色的路灯')
    await expect(quality).toHaveValue('high')
    // Opening the copy can pan the viewport to keep it above the composer.
    const original = (await page.locator('.react-flow__node-image_generation:not(.selected)').boundingBox())!
    const copy = (await selected.boundingBox())!
    expect(Math.abs(copy.x - original.x) > original.width || Math.abs(copy.y - original.y) > original.height).toBe(true)
    await page.screenshot({ path: test.info().outputPath('node-toolbar.png') })
    await expect(toolbar.getByRole('button', { name: /No media to preview|暂无可预览/ })).toBeDisabled()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(1)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expectInsideCanvas(page, nodes)
    await nodes.click({ position: { x: 18, y: 18 } })
    await page.keyboard.press('ControlOrMeta+d')
    await expectSelectedCopy()
    await expect(page.getByRole('button', { name: /New node|新建节点/ })).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(1)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expectInsideCanvas(page, nodes)
    await nodes.click({ position: { x: 18, y: 18 } })
    await nodes.click({ button: 'right', position: { x: 24, y: 24 } })
    await page.getByRole('menuitem', { name: /Duplicate|创建副本/ }).click()
    await expectSelectedCopy()
    await selected.click({ button: 'right', position: { x: 24, y: 24 } })
    await page.getByRole('menuitem', { name: /Delete|删除/ }).click()
    await expect(nodes).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodes).toHaveCount(2)
  })
})

test('复制节点后从系统剪贴板粘贴图片只导入一次，不粘贴旧节点', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="text"]').click()
    const text = page.locator('.react-flow__node-text')
    await expect(text).toHaveCount(1)
    await text.click({ position: { x: 16, y: 14 } })
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.getByText(/Nodes copied|已复制节点/)).toBeVisible()
    await page.evaluate(async png => {
      const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })])
    }, MOCK_PNG_BASE64.scene)
    await page.keyboard.press('ControlOrMeta+v')
    const images = page.locator('.react-flow__node-local_upload img')
    await expect(images).toHaveCount(1)
    await expect(text).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(images).toHaveCount(0)
    await expect(page.locator('.react-flow__node')).toHaveCount(1)
    await text.click({ position: { x: 16, y: 14 } })
    await page.keyboard.press('ControlOrMeta+c')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(text).toHaveCount(2)
    await expect(images).toHaveCount(0)
  })
})

test('手动新建音频节点，播放原件并随撤销重做恢复媒体引用', async () => {
  const root = process.env.HUA_FFMPEG_ROOT || '/usr'
  const ffmpeg = join(root, 'bin', 'ffmpeg')
  await withApp(async ({ openCanvas, page, home, resizeWindow }) => {
    await resizeWindow(1024, 720)
    await page.emulateMedia({ colorScheme: 'dark' })
    const wav = join(home, 'sine.wav')
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', wav])
    const buffer = readFileSync(wav)
    await openCanvas()
    const choose = async (data: Buffer) => {
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      const chooser = page.waitForEvent('filechooser')
      await page.locator('[data-node-kind="audio"]').click()
      await (await chooser).setFiles({ name: 'Rain sound effect — long original audio track.wav', mimeType: 'audio/wav', buffer: data })
    }
    const audio = page.locator('.react-flow__node-local_upload audio')
    await choose(Buffer.from('not audio'))
    const error = page.getByRole('alert').filter({ hasText: /Some files could not be imported|部分文件导入失败/ })
    await expect(error).toBeVisible()
    await expect(audio).toHaveCount(0)
    await error.getByRole('button').click()
    await choose(buffer)
    await expect(audio).toHaveCount(1)
    const player = page.locator('.react-flow__node-local_upload [data-audio-player]')
    await expect(player.locator('i')).toHaveCount(96)
    await expect(audio).not.toHaveAttribute('controls', '')
    await player.getByRole('button').click()
    await expect(player.locator('[data-played=true]').first()).toBeVisible()
    await player.getByRole('button').click()
    await player.getByRole('slider').click()
    await expect.poll(() => audio.evaluate(el => (el as HTMLAudioElement).currentTime)).toBeCloseTo(2, 0)
    await expect(page.locator('.react-flow__node-local_upload')).toContainText('0:04')
    await expect(page.locator('.react-flow__node-local_upload.selected')).toHaveCount(1, { timeout: 5000 })
    await expect(page.locator('[data-node-toolbar] a[download]')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('node-audio.png') })
    await page.locator('[data-node-toolbar]').getByRole('button', { name: /fullscreen|全屏查看/i }).click()
    await expect(page.locator('dialog [data-audio-player]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog audio')).toHaveCount(0)
    await page.locator('[data-node-toolbar] a[download]').click()
    await expect(async () => {
      expect(readFileSync(join(home, 'download.wav')).equals(buffer)).toBe(true)
    }).toPass({ timeout: 5000 })
    await page.locator('.react-flow__node-local_upload').click({ position: { x: 22, y: 18 } })
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const wavMedia = db.prepare("SELECT id, duration_ms FROM media_objects WHERE mime = 'audio/wav'").get()
      expect(wavMedia).toMatchObject({ duration_ms: 4000 })
      const upload = { media_id: wavMedia!.id, role: 'upload' }
      const refs = () => db.prepare("SELECT id, media_id, role FROM media_refs WHERE owner_kind = 'canvas_node' AND deleted_at IS NULL").all()
      const original = refs()
      expect(original).toMatchObject([upload])
      await page.locator('.react-flow__node-local_upload').click({ button: 'right', position: { x: 22, y: 18 } })
      await page.getByRole('menuitem', { name: /^(Copy|复制)$/ }).click()
      await page.keyboard.press('ControlOrMeta+v')
      await expect(audio).toHaveCount(2)
      expect(refs()).toMatchObject([upload, upload])
      await expect(page.getByRole('button', { name: /New node|新建节点/ })).toBeEnabled()
      await page.keyboard.press('ControlOrMeta+z')
      await expect(audio).toHaveCount(1)
      expect(refs()).toEqual(original)
      await expect(page.getByRole('button', { name: /New node|新建节点/ })).toBeEnabled()
      await page.keyboard.press('ControlOrMeta+z')
      await expect(audio).toHaveCount(0)
      expect(refs()).toHaveLength(0)
      await expect(page.getByRole('button', { name: /New node|新建节点/ })).toBeEnabled()
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(audio).toHaveCount(1)
      expect(refs()).toEqual(original)
    } finally {
      db.close()
    }
  }, { mediaImport: true, downloadFile: 'download.wav' })
})

for (const kind of ['node_group', 'flow_group']) {
  test(`空组折叠再展开恢复默认和手调尺寸 ${kind}`, async () => {
    await withApp(async ({ openCanvas, page, resizeWindow }) => {
      await resizeWindow(1440, 900)
      await openCanvas()
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      await page.locator(`[data-node-kind="${kind}"]`).click()
      const group = page.locator(`.react-flow__node-${kind}`)
      const toggle = group.locator('[data-action="toggle-collapse"]')
      const size = () => group.evaluate((node: HTMLElement) => [node.offsetWidth, node.offsetHeight])
      const roundTrip = async () => {
        const before = await size()
        await toggle.click()
        await expect(group.locator('[data-group-collapsed="true"]')).toBeVisible()
        await expect.poll(async () => (await size())[1]).toBeLessThan(120)
        await toggle.click()
        await expect(group.locator('[data-group-collapsed="false"]')).toBeVisible()
        await expect.poll(size).toEqual(before)
      }
      await roundTrip()
      const before = await size()
      const corner = group.locator('.react-flow__resize-control.handle.bottom.right')
      await corner.hover()
      const box = (await corner.boundingBox())!
      await page.mouse.down()
      await page.mouse.move(box.x - 80, box.y - 40, { steps: 8 })
      await page.mouse.up()
      await expect.poll(size).not.toEqual(before)
      await roundTrip()
    })
  })
}

test('空组可缩放，拖入和批量加入保留组编号，移出最后一个成员可撤销', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="node_group"]').click()
    const group = page.locator('.react-flow__node-node_group')
    const member = page.locator('.react-flow__node-text')
    const count = group.locator('[data-group-member-count]')
    await expect(count).toHaveAttribute('data-group-member-count', '0')
    const id = (await group.getAttribute('data-id'))!
    const initial = (await group.boundingBox())!
    const corner = (await group.locator('.react-flow__resize-control.handle.bottom.right').boundingBox())!
    const x = corner.x + corner.width / 2
    const y = corner.y + corner.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 90, y - 50, { steps: 10 })
    await page.mouse.up()
    await expect.poll(async () => (await group.boundingBox())!.width).toBeLessThan(initial.width - 70)

    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="text"]').click()
    await expect(member).toBeVisible()
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await page.waitForTimeout(400)
    const before = await canvasPoint(member)
    const from = (await member.boundingBox())!
    const to = (await group.boundingBox())!
    expect(Math.abs(from.x - to.x) > to.width || Math.abs(from.y - to.y) > to.height).toBe(true)
    await page.mouse.move(from.x + 20, from.y + 16)
    await page.mouse.down()
    await page.mouse.move(to.x + (to.width - from.width) / 2 + 20, to.y + (to.height - from.height) / 2 + 16, { steps: 15 })
    await page.mouse.up()
    await expect(count).toHaveAttribute('data-group-member-count', '1')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(count).toHaveAttribute('data-group-member-count', '0')
    expect(await canvasPoint(member)).toEqual(before)
    await member.click({ position: { x: 20, y: 16 } })
    await group.locator('[data-group-header] strong').click({ modifiers: ['Shift'] })
    const join = page.getByRole('button', { name: /Add to group|加入分组/ })
    await expect(join).toBeEnabled()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
      await join.hover()
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`join-${colorScheme}.png`) })
    }
    await join.click()
    await expect(group).toHaveAttribute('data-id', id)
    await expect(count).toHaveAttribute('data-group-member-count', '1')
    await page.locator('.react-flow__pane').click({ position: { x: 30, y: 140 } })
    await member.click({ position: { x: 20, y: 16 } })
    await page.locator('[data-node-toolbar]').getByRole('button', { name: /Remove from group|移出组/ }).click()
    await expect(count).toHaveAttribute('data-group-member-count', '0')
    expect(await canvasPoint(member)).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(count).toHaveAttribute('data-group-member-count', '1')
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('提交图片期间 Host 意外退出后显示重启提示并结束提交状态', async () => {
  const pending = Promise.withResolvers<void>()
  await withApp(async ({ openCanvas, page, home, waitForNode, requests }) => {
    try {
      await openCanvas()
      await addImageNode(page)
      await page.getByLabel(/^(Prompt|提示词)$/).fill('画一只猫')
      const card = await waitForNode(/^(Generate image|生成图片)$/)
      await page.getByTestId('node-run-button').click()
      await expect.poll(() => requests.length).toBe(1)
      await expect(card).toContainText(/Submitting…|正在提交…/)
      const pid = Number(await readFile(join(home, 'host.pid'), 'utf8'))
      expect(pid).toBeGreaterThan(1)
      process.kill(pid, 'SIGKILL')
      await expect(page.getByRole('alert')).toContainText(/background service stopped.*Restart|后台服务已停止.*重启/, { timeout: 5000 })
      await expect(page.getByText(/Submitting…|正在提交…/)).toHaveCount(0)
      await page.screenshot({ path: test.info().outputPath('host-stopped.png') })
    } finally {
      pending.resolve()
    }
  }, { expectHostExit: true, beforeImage: () => pending.promise })
})

test('从画布保存视频片段，在对话中引用并在素材库预览', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow, chat, openAssetsBoard, home }) => {
    await resizeWindow(1100, 780)
    await page.emulateMedia({ colorScheme: 'dark' })
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const picker = page.waitForEvent('filechooser')
    await page.locator('[data-node-kind="local_upload"]').click()
    const buffer = await readFile(SAMPLE_SHOT_MP4_PATH)
    await (await picker).setFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer })
    const node = page.locator('.react-flow__node-local_upload')
    await expect(node.locator('video')).toBeVisible()
    await node.click({ button: 'right', position: { x: 12, y: 12 } })
    await page.locator('[data-action="save-asset"]').click()
    const dialog = page.getByRole('dialog', { name: /Save video clip|保存视频片段/ })
    await dialog.getByRole('button', { name: /Category|类别/ }).click()
    await page.getByRole('menuitem', { name: /^(Scene|场景)$/ }).click()
    await dialog.locator('input').fill('旧港')
    await dialog.locator('video').evaluate(async element => {
      const player = element as HTMLVideoElement
      const poster = new Image()
      poster.src = player.poster
      await poster.decode()
    })
    await page.screenshot({ path: test.info().outputPath('video-save.png') })
    await dialog.locator('[type="submit"]').click()
    await expect(dialog).toHaveCount(0)
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const row = db.prepare(`SELECT m.bytes, m.duration_ms, m.mime, m.id FROM media_objects m
        JOIN media_refs r ON m.id=r.media_id JOIN story_assets a ON a.id=r.owner_id
        WHERE r.owner_kind='story_asset_video' AND r.deleted_at IS NULL AND a.name='旧港'
        AND json_extract(a.videos_json, '$[0].mediaId')=m.id`).get()
      expect(row).toMatchObject({ bytes: buffer.length, duration_ms: 2000, mime: 'video/mp4' })
      expect(db.prepare('SELECT rev FROM cloud_outbox WHERE entity_id=?').get(row!.id!)).toBeDefined()
    } finally {
      db.close()
    }
    await chat('查看画布')
    const composer = page.locator('aside [data-composer-input]')
    await expect(composer).toHaveText('')
    await composer.press('@')
    const clipName = /旧港 · (Video|视频) 1/
    const option = page.getByRole('option').filter({ hasText: clipName })
    await expect(option).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('video-mention.png') })
    await option.click()
    await expect(page.locator('[data-composer-chip="storyMedia"]')).toContainText(clipName)
    const board = await openAssetsBoard()
    await board.getByRole('button', { name: /旧港/ }).click()
    const clips = board.getByTestId('asset-videos')
    await expect(clips).toContainText('MP4')
    const player = clips.locator('video')
    await expect(player).toHaveAttribute('poster', /v=poster/)
    await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).videoWidth)).toBe(128)
    await player.evaluate(async element => {
      const video = element as HTMLVideoElement
      video.muted = true
      await video.play()
    })
    await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
    await player.evaluate(el => { (el as HTMLVideoElement).pause() })
    await page.screenshot({ path: test.info().outputPath('video-preview.png') })
    await clips.getByRole('button', { name: /Remove clip|移除片段/ }).click()
    await expect(clips).toHaveCount(0)
  }, { mediaImport: true })
})

test('从画布存为角色声音，在对话中引用并在素材库试听', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow, chat, openAssetsBoard, home }) => {
    await resizeWindow(1440, 900)
    await page.emulateMedia({ colorScheme: 'light' })
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const picker = page.waitForEvent('filechooser')
    await page.locator('[data-node-kind="audio"]').click()
    function recordingFile(hz: number) {
      const path = join(home, String(hz) + '.wav')
      execFileSync(join(process.env.HUA_FFMPEG_ROOT || '/usr', 'bin', 'ffmpeg'),
        ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + String(hz) + ':duration=4', path])
      return readFileSync(path)
    }
    const buffer = recordingFile(440)
    await (await picker).setFiles({ name: 'sound.wav', mimeType: 'audio/wav', buffer })
    const node = page.locator('.react-flow__node-local_upload')
    await expect(node.locator('[data-audio-player]')).toBeVisible()
    await node.click({ button: 'right', position: { x: 12, y: 12 } })
    await page.locator('[data-action="save-asset"]').click()
    const dialog = page.getByRole('dialog', { name: /Save as character voice|存为角色声音/ })
    await dialog.getByRole('textbox').fill('林岚')
    await page.screenshot({ path: test.info().outputPath('voice-save.png') })
    await dialog.locator('[type="submit"]').click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const second = page.waitForEvent('filechooser')
    await page.locator('[data-node-kind="audio"]').click()
    await (await second).setFiles({ name: 'second.wav', mimeType: 'audio/wav', buffer: recordingFile(660) })
    const another = node.filter({ hasText: 'second.wav' })
    await expect(another.locator('[data-audio-player]')).toBeVisible()
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expectInsideCanvas(page, another)
    await another.click({ button: 'right', position: { x: 12, y: 12 } })
    await page.locator('[data-action="save-asset"]').click()
    await dialog.getByRole('button', { name: /New character|新建角色/ }).click()
    await page.getByRole('menuitem', { name: '林岚', exact: true }).click()
    await expect(dialog.getByRole('textbox')).toHaveCount(0)
    await dialog.locator('[type="submit"]').click()
    await expect(dialog).toHaveCount(0)
    await chat('查看画布')
    const composer = page.locator('aside [data-composer-input]')
    await expect(composer).toHaveText('')
    await composer.press('@')
    const option = page.getByRole('option').filter({ hasText: /林岚.*(Primary voice|主声音)/ })
    await expect(option).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('voice-mention.png') })
    await option.click()
    await expect(page.locator('[data-composer-chip="storyMedia"]')).toContainText('林岚')
    const board = await openAssetsBoard()
    await board.getByRole('button', { name: /林岚/ }).click()
    const voices = board.getByTestId('asset-voices')
    await expect(voices.locator('audio')).toHaveCount(2)
    const players = voices.locator('[data-audio-player] button')
    await players.first().click()
    await expect(voices.locator('audio').first()).toHaveJSProperty('paused', false)
    await players.last().click()
    await expect(voices.locator('audio').last()).toHaveJSProperty('paused', false)
    await expect(voices.locator('audio').first()).toHaveJSProperty('paused', true)
    const next = await voices.locator('audio').nth(1).getAttribute('src')
    await voices.getByRole('button', { name: /Make primary|设为主声音/ }).click()
    const player = voices.locator('audio').first()
    await expect(player).toHaveAttribute('src', next!)
    await expect(voices.getByRole('slider').first()).toBeVisible()
    await player.evaluate(async element => {
      const audio = element as HTMLAudioElement
      audio.muted = true
      await audio.play()
    })
    await page.screenshot({ path: test.info().outputPath('voice-preview.png') })
  }, { mediaImport: true })
})

test('上传图片标注后可撤销，重启可继续标注，交给助手不自动发送', async () => {
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await annotateUpload(app.page)
    await app.restart()
    await app.reopenCanvas()
    await reopenAnnotation(app.page)
    expect(app.requests).toHaveLength(0)
  }, { mediaImport: true, patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('多图拼图保留来源、支持换序和重启后恢复', async () => {
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await collageUploads(app.page)
    await app.restart()
    await app.reopenCanvas()
    await expect(app.page.locator('.react-flow__node-local_upload')).toHaveCount(5)
    expect(app.requests).toHaveLength(0)
  }, { mediaImport: true, patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('上传图片裁切后保留原图，单步撤销重做与重启恢复旁置节点', async () => {
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await cropUpload(app.page)
    await app.restart()
    await app.reopenCanvas()
    await expect(app.page.locator('.react-flow__node-local_upload article img')).toHaveCount(2)
    expect(app.requests).toHaveLength(0)
  }, { mediaImport: true, patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('节点右键保存当前图片到故事资产，避免重复保存', async () => {
  await withApp(async ({ openCanvas, page, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    const picker = page.waitForEvent('filechooser')
    await page.locator('[data-node-kind="local_upload"]').click()
    await (await picker).setFiles({ name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') })
    const node = page.locator('.react-flow__node-local_upload')
    await node.click({ button: 'right' })
    const save = page.locator('[data-action="save-asset"]')
    await expect(save).toBeEnabled()
    await page.screenshot({ path: test.info().outputPath('asset-menu.png') })
    await save.click()
    const dialog = await fillSceneAssetDialog(page, '星空')
    await page.screenshot({ path: test.info().outputPath('asset-dialog.png') })
    await dialog.locator('[type="submit"]').click()
    await expect(dialog).toHaveCount(0)
    await node.click({ button: 'right' })
    await expect(save).toBeDisabled()
    await page.keyboard.press('Escape')
    const toolbar = page.locator('[data-node-toolbar]')
    // The context menu opens at the pointer and may cover it, so leave first to make this hover a real entry.
    await page.mouse.move(0, 0)
    await node.hover()
    const originalId = await node.getAttribute('data-id')
    const originalUrl = await node.locator('img').getAttribute('src')
    await expect(toolbar.getByRole('button', { name: /Saved to story assets|已保存到故事资产/ })).toBeDisabled()
    await replaceUpload(node, { name: 'new.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.shot2, 'base64') })
    await expect(node).toContainText('new.png')
    expect(await node.getAttribute('data-id')).toBe(originalId)
    // The file chooser may return with the pointer already over the replacement.
    await page.mouse.move(0, 0)
    await node.hover()
    await expect(toolbar.getByRole('button', { name: /Save to story assets|保存到故事资产/ })).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(node).toContainText('scene.png')
    expect(await node.locator('img').getAttribute('src')).toBe(originalUrl)
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      expect(db.prepare('SELECT a.name, a.asset_type, i.media_id FROM story_assets a JOIN story_asset_images i ON i.asset_id = a.id').all())
        .toEqual([{ name: '星空', asset_type: 'scene', media_id: (await node.locator('img').getAttribute('src'))?.split('?')[0]?.split('/').at(-1) }])
    } finally {
      db.close()
    }
  }, { mediaImport: true })
})

test('生成工具条打开全屏与任务历史，切换版本恢复提示词并重新跟随最新', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="image_generation"]').click()
    const toolbar = page.locator('[data-node-toolbar]')
    const prompt = page.getByTestId('generation-composer').locator('textarea').first()
    const history = page.locator('[data-node-history]')
    await expect(toolbar.getByRole('button')).toHaveCount(3)
    await expect(toolbar.getByRole('button').nth(1)).toBeDisabled()
    await toolbar.getByRole('button').first().click()
    await expect(history).toContainText(/No generated versions|暂无|还没有/)
    await history.locator('header button').click()
    const node = page.locator('.react-flow__node-image_generation')
    for (const [index, text] of ['画一只猫', '画一只狗'].entries()) {
      await prompt.fill(text)
      await page.getByTestId('node-run-button').click()
      if (index === 0) await expect(node.getByRole('img')).toBeVisible()
      else await expect(node.getByTestId(/^version-select-/)).toHaveCount(index + 1)
    }
    await toolbar.getByRole('button', { name: /fullscreen|全屏查看/i }).click()
    const viewer = page.getByTestId('hua-media-viewer')
    await expect(viewer).toBeVisible()
    await expect(viewer.getByTestId('hua-media-crop')).toBeVisible()
    await viewer.locator('img').first().evaluate(image => (image as HTMLImageElement).decode())
    await page.screenshot({ path: test.info().outputPath('fullscreen.png') })
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()
    await toolbar.getByRole('button', { name: /history|历史/i }).click()
    const tasks = history.locator('[data-history-task]')
    await expect(tasks).toHaveCount(2)
    const previews = tasks.locator('img')
    await expect(previews).toHaveCount(2)
    await previews.evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())))
    const times = tasks.locator('time')
    await expect(times).toHaveCount(2)
    expect(await times.evaluateAll(elements => elements.every(element =>
      element.textContent === new Date((element as HTMLTimeElement).dateTime).toLocaleString('zh'),
    ))).toBe(true)
    await page.mouse.move(100, 300)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('history-loaded.png') })
    await tasks.last().getByRole('button').first().click()
    await expect(tasks.last()).toHaveAttribute('data-pinned', 'true')
    await expect(prompt).toHaveValue('画一只猫')
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.mouse.move(100, 300)
      await page.screenshot({ path: test.info().outputPath('history-' + colorScheme + '.png') })
    }
    const follow = history.locator(':scope > button')
    await follow.click()
    await expect(follow).toHaveAttribute('aria-pressed', 'true')
    await expect(tasks.last()).toHaveAttribute('data-pinned', 'false')
    await history.locator(':scope > header button').click()
    await expect(prompt).toBeVisible()
  }, { asyncProviders: {}, patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('先引用再切换组运行方式会提示重新引用，撤销恢复草稿和已发消息中的原组', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="text"]').click()
    await page.locator('[data-action="group-node"]').click()
    const group = page.locator('.react-flow__node-node_group')
    await group.locator('[data-group-header] strong').click()
    const id = (await group.getAttribute('data-id'))!
    const title = await group.locator('[data-group-header] strong').innerText()
    const mention = `@[${title}](node:${id})`
    const editor = page.locator('main[data-mode] aside [data-composer-input]')
    await editor.press('@')
    const menu = page.locator('[data-composer-overlay]').getByRole('listbox')
    await expect(menu).toContainText(title)
    await editor.press('Escape')
    await editor.press('Backspace')
    await expect(editor).toHaveText('')
    const chip = page.locator('main[data-mode] aside [data-composer-chip="canvasNode"]')
    await page.locator('[data-action="reference-agent"]').click()
    await expect(chip).toContainText(title)
    await page.getByRole('button', { name: /Enlarge canvas|放大画布/ }).click()
    await expect(chip).toContainText(title)
    await page.getByRole('button', { name: /Show conversation|展开对话/ }).click()
    await expect(chip).toContainText(title)
    const toolbar = page.locator('[data-node-toolbar]')
    await toolbar.locator('[data-mode]').click()
    await page.screenshot({ path: test.info().outputPath('group-modes.png') })
    await page.getByRole('menuitemradio', { name: /Follow connections|按连线运行/ }).click()
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(1)
    const warning = page.getByRole('status').filter({ hasText: /rebuilt|已重建/ })
    await expect(warning).toContainText(/reference.*again|重新引用/)
    await expect(chip).toContainText(title)
    await page.screenshot({ path: test.info().outputPath('group-draft.png') })
    await expect(toolbar.locator('[data-labeled]')).toBeDisabled()
    await toolbar.getByRole('button', { name: /Fit to contents|适应内容/ }).click()
    const header = page.locator('[data-group-header]')
    await expectInsideCanvas(page, header)
    await page.screenshot({ path: test.info().outputPath('group-fit.png') })
    await page.locator('.react-flow__pane').click({ position: { x: 30, y: 140 } })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(group).toHaveAttribute('data-id', id)
    await expect(warning).toBeHidden()
    await expect(chip).toContainText(title)
    await page.getByRole('button', { name: /^(Send message|发送消息)$/ }).click()
    const sent = page.locator(`[data-canvas-node-ref="${id}"]`)
    await expect(sent).toHaveAttribute('title', mention)
    await expect(page.getByText(/已在画布上添加文本节点/).first()).toBeVisible()
    await page.locator('.react-flow__pane').click({ position: { x: 30, y: 140 } })
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(group).toHaveCount(0)
    await expect(warning).toBeVisible()
    await expect(sent).toHaveAttribute('title', mention)
    await page.screenshot({ path: test.info().outputPath('group-reference.png') })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(group).toHaveAttribute('data-id', id)
    await expect(warning).toBeHidden()
    await expect(sent).toHaveAttribute('title', mention)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(warning).toBeVisible()
    await warning.getByRole('button', { name: /Close|关闭/ }).click()
    await expect(warning).toBeHidden()
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expectInsideCanvas(page, header)
    await page.screenshot({ path: test.info().outputPath('group-fit-view.png') })
    await header.locator('strong').click()
    await page.locator('[data-action="reference-agent"]').click()
    await expect(page.locator('[data-composer-chip="canvasNode"]')).toContainText(title)
    await expect(sent).toHaveAttribute('title', mention)
  })
})

test('右键移出嵌套流程组，保留外层组和其他成员并支持撤销', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    await pane.dblclick({ position: { x: 140, y: 440 } })
    await page.locator('[data-node-kind="text"]').click()
    const text = page.locator('.react-flow__node-text')
    await expect(text).toBeVisible()
    await expect(page.locator('[data-sync="synced"]')).toHaveCount(1)
    await pane.dblclick({ position: { x: 580, y: 440 } })
    await page.locator('[data-node-kind="text"]').click()
    await page.locator('[data-action="group-flow"]').click()
    const flow = page.locator('.react-flow__node-flow_group')
    await flow.locator('[data-group-header] strong').click()
    const id = (await flow.getAttribute('data-id'))!
    await text.first().click({ modifiers: ['Shift'], position: { x: 20, y: 16 } })
    await page.locator('[data-action="group-node"]').click()
    const groups = page.locator('.react-flow__node-node_group')
    const outerId = (await groups.getAttribute('data-id'))!
    const outer = groups.and(page.locator(`[data-id="${outerId}"]`))
    const count = outer.locator('[data-group-member-count]')
    await expect(count).toHaveAttribute('data-group-member-count', '2')
    const title = flow.locator('[data-group-header] strong')
    await pane.click({ position: { x: 30, y: 140 } })
    await title.click()
    const mode = page.locator('[data-node-toolbar] [data-mode]')
    const manual = page.getByRole('menuitemradio', { name: /Run individually|单独运行/ })
    await mode.click()
    await expect(manual).toBeEnabled()
    await manual.click()
    await expect(flow).toHaveCount(0)
    await expect(groups).toHaveCount(2)
    await expect(count).toHaveAttribute('data-group-member-count', '2')
    const inner = page.locator(`.react-flow__node-node_group:not([data-id="${outerId}"])`)
    await expect(inner.locator('[data-group-member-count]')).toHaveAttribute('data-group-member-count', '1')
    await pane.click({ position: { x: 30, y: 140 } })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(flow).toHaveAttribute('data-id', id)
    await expect(groups).toHaveCount(1)
    await expect(count).toHaveAttribute('data-group-member-count', '2')
    await title.click({ button: 'right' })
    const detach = page.getByRole('menuitem', { name: /Remove from group|移出组/ })
    await expect(detach).toBeEnabled()
    await page.screenshot({ path: test.info().outputPath('group-detach.png') })
    await detach.click()
    await expect(detach).toBeHidden()
    await expect(count).toHaveAttribute('data-group-member-count', '1')
    await expect(outer).toHaveAttribute('data-id', outerId)
    await expect(flow).toHaveAttribute('data-id', id)
    await expect(flow.locator('[data-group-member-count]')).toHaveAttribute('data-group-member-count', '1')
    await title.click()
    await mode.click()
    await expect(manual).toBeEnabled()
    await page.keyboard.press('Escape')
    await pane.click({ position: { x: 30, y: 140 } })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(count).toHaveAttribute('data-group-member-count', '2')
    await title.click({ button: 'right' })
    await expect(detach).toBeEnabled()
  })
})

test('停靠面板保存提示词与参考图，切换选区后提交视频生成', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow, providerReplay }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const node = page.locator('.react-flow__node-video_generation')
    const dock = page.getByTestId('generation-composer')
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.locator('[data-node-kind="video_generation"]').click()
    const prompt = '海风吹过礁石，镜头缓慢推近灯塔，海面浮现第一缕晨光。'
    await dock.getByLabel(/^(Prompt|提示词)$/).fill(prompt)
    const references = dock.locator('[data-slot="referenceImages"]')
    await dock.locator('[data-video-mode="references"]').click()
    await references.click()
    const slot = dock.locator('[data-media-slot="referenceImages"]')
    const image = slot.locator('img')
    await slot.locator('input[type=file]').setInputFiles({
      name: 'sea.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(image).toBeVisible()
    await image.locator('..').dragTo(pane, { targetPosition: { x: 24, y: 100 } })
    await expect(image).toHaveCount(0)
    await slot.locator('input[type=file]').setInputFiles({
      name: 'sea.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await image.hover()
    await slot.getByRole('button', { name: /Remove|移除/ }).click()
    await expect(image).toHaveCount(0)
    await slot.evaluate((element, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], 'sunrise.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    }, MOCK_PNG_BASE64.shot1)
    await expect(image).toBeVisible()
    await pane.click({ position: { x: 24, y: 100 } })
    await expect(dock).toHaveCount(0)
    await node.click({ position: { x: 32, y: 24 } })
    await expect(dock.getByLabel(/^(Prompt|提示词)$/)).toHaveValue(prompt)
    await expect.poll(() => image.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ path: test.info().outputPath('composer-' + colorScheme + '.png') })
    }
    await dock.getByTestId('node-run-button').click()
    await expect.poll(() => providerReplay?.videoRequests.length).toBe(1)
    expect(providerReplay?.videoRequests[0]?.body.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: expect.stringContaining(prompt) }),
      expect.objectContaining({ type: 'image_url', role: 'reference_image' }),
    ]))
    await expect(node.locator('[data-run-status="succeeded"]').first()).toBeVisible()
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 0 } })
})

test('多选以批量操作替换编辑器，只运行生成节点', async () => {
  await withApp(async ({ openCanvas, page, requests }) => {
    await openCanvas()
    const add = page.getByRole('button', { name: /New node|新建节点/ })
    await add.click()
    await page.locator('[data-node-kind="image_generation"]').click()
    const dock = page.getByTestId('generation-composer')
    await dock.getByLabel(/^(Prompt|提示词)$/).fill('画一只猫')
    await add.click()
    await page.locator('[data-node-kind="text"]').click()
    await page.locator('.react-flow__pane').click({ position: { x: 24, y: 100 } })
    await page.keyboard.press('ControlOrMeta+a')
    await expect(dock).toHaveCount(0)
    const actions = page.locator('[data-canvas-selection-bar]')
    await expect(actions).toHaveAttribute('data-selected-count', '2')
    await actions.getByRole('button', { name: /Run selected nodes|运行选中节点/ }).click()
    await expect(page.locator('.react-flow__node-image_generation').getByRole('img')).toBeVisible()
    expect(requests).toHaveLength(1)
  })
})

test('模型工具条切换生图和视频模型时保留兼容字段并修正不兼容参数', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const dock = page.getByTestId('generation-composer')
    const add = page.getByRole('button', { name: /New node|新建节点/ })
    const prompt = dock.locator('textarea')
    const model = dock.locator('[data-picker=models] > button')
    const frame = dock.locator('[data-picker=frame] > button')
    const count = dock.locator('[data-picker=count] > button')
    const duration = dock.locator('[data-param-key=durationSeconds] select')
    async function choose(name: string) {
      await model.click()
      await dock.locator('[data-model-key]').getByText(name, { exact: true }).click()
      await expect(model).toHaveText(name)
      await expect.poll(() => model.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await expectWholeParameters(dock)
    }
    await add.click()
    await page.locator('[data-node-kind="image_generation"]').click()
    await prompt.fill('雨后的小镇，街角花店刚刚开门。')
    await choose('Gemini 3.1 Flash Image')
    await count.click()
    const input = dock.locator('[data-picker=count] input')
    await input.fill('3')
    await input.press('Escape')
    await expect(count).toHaveText('1')
    await count.click()
    await input.fill('99')
    await input.press('Enter')
    await expect(count).toHaveText('16')
    await frame.click()
    await dock.getByRole('button', { name: '4K', exact: true }).click()
    await dock.getByRole('button', { name: '9:16', exact: true }).click()
    await expect(frame).toHaveText('9:16 · 4K')
    const panel = dock.locator('[data-picker=frame] [popover]')
    const bounds = (await panel.boundingBox())!
    expect(bounds.x).toBeGreaterThan(500)
    expect(bounds.y).toBeGreaterThan(10)
    expect(bounds.y + bounds.height).toBeLessThan((await frame.boundingBox())!.y)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.screenshot({ path: test.info().outputPath('model-image-light.png') })
    await page.keyboard.press('Escape')
    await choose('Imagen 4')
    await expect(frame).toHaveText('9:16 · 1K')
    await expect(count).toHaveText('1')
    await expect(prompt).toHaveValue('雨后的小镇，街角花店刚刚开门。')
    await add.click()
    await page.locator('[data-node-kind="video_generation"]').click()
    await expect(dock.locator('[data-video-mode="references"]')).toBeVisible()
    const videoPrompt = '镜头从花店窗前缓缓向街道移动。'
    await prompt.fill(videoPrompt)
    await choose('Seedance 2.0')
    await expect(prompt).toHaveValue(videoPrompt)
    await duration.selectOption('6')
    await frame.click()
    await dock.getByRole('button', { name: '1080p' }).click()
    await page.keyboard.press('Escape')
    await dock.locator('[data-picker=advanced] > button').click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: test.info().outputPath('model-video-dark.png') })
    await page.keyboard.press('Escape')
    await choose('Veo 3.1')
    await expect(frame).toContainText('1080p')
    await expect(duration).toHaveValue('8')
    const advanced = dock.locator('[data-picker=advanced] > button')
    const people = dock.locator('[data-param-key=personGeneration] select')
    await advanced.click()
    await expect(people).toHaveValue('')
    await expect(people.locator('option[value="allow_adult"]')).toHaveAttribute('disabled', '')
    await people.selectOption('allow_all')
    await page.keyboard.press('Escape')
    await expect(duration.locator('option')).toHaveCount(1)
    await expect(duration).toHaveValue('8')
    await expect(dock.getByTestId('inspector-invalid-params')).toHaveCount(0)
    await choose('Seedance 2.5')
    const mode = dock.locator('[data-param-key=omniReferenceTaskType] select')
    const cardRun = page.getByTestId('video-card-run-button')
    const dockRun = dock.getByTestId('node-run-button')
    // The replay provider connects only Seedance 2.0. Check the media-specific feedback independently.
    for (const [task, hint] of [
      ['edit', /Add a reference video|请添加参考视频/],
      ['reference', /Add a reference image|请添加参考图/],
    ] as const) {
      await mode.selectOption(task)
      await expect(dock.getByText(hint)).toBeVisible()
      await expect(dockRun).toBeDisabled()
      await expect(cardRun).toHaveCount(0)
    }
    await mode.selectOption('auto')
    await choose('Seedance 2.0')
    await frame.click()
    await dock.getByRole('button', { name: '720p', exact: true }).click()
    await page.keyboard.press('Escape')
    await duration.selectOption('6')
    const audioTab = dock.locator('[data-slot="referenceAudios"]')
    await dock.locator('[data-video-mode="references"]').click()
    await audioTab.click()
    const audio = dock.locator('[data-media-slot="referenceAudios"]')
    const wav = execFileSync(join(process.env.HUA_FFMPEG_ROOT || '/usr', 'bin', 'ffmpeg'),
      ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-f', 'wav', 'pipe:1'])
    await audio.locator('input[type=file]').setInputFiles({ name: 'waves.wav', mimeType: 'audio/wav', buffer: wav })
    await expect(audioTab).toContainText('1')
    await expect(dockRun).toBeEnabled()
    await model.click()
    await expect(dock.locator('[data-model-key]').getByText('Seedance 2.0 mini', { exact: true })).toHaveCount(0)
    await expect(dock.locator('[data-model-key]').getByText('Seedance 2.5', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await dock.locator('[data-slot="referenceImages"]').click()
    const slot = dock.locator('[data-media-slot="referenceImages"]')
    await slot.locator('input[type=file]').setInputFiles({
      name: 'flower.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(slot.locator('img')).toBeVisible()
    await expect(dockRun).toBeEnabled()
    await choose('Seedance 2.0 mini')
    await audioTab.click()
    await audio.getByRole('button', { name: /Remove|移除/ }).click()
    await expect(audioTab).toContainText('0')
    await dock.locator('[data-slot="referenceImages"]').click()
    await choose('Veo 3.1')
    await expect(frame).toContainText('720p')
    await expect(duration).toHaveValue('8')
    await expect(duration.locator('option')).toHaveCount(1)
    await advanced.click()
    await expect(people.locator('option[value="allow_all"]')).toHaveAttribute('disabled', '')
    await people.selectOption('allow_adult')
    await page.keyboard.press('Escape')
    await slot.getByRole('button', { name: /Remove|移除/ }).click()
    const peopleWarning = dock.getByText(/Set person generation to Auto|当前素材与人物生成设置不匹配/)
    await expect(peopleWarning).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('veo-media-change.png') })
    await advanced.click()
    await people.selectOption('')
    await expect(peopleWarning).toHaveCount(0)
    await page.keyboard.press('Escape')
    await duration.selectOption('6')
    await expect(duration).toHaveValue('6')
    await choose('Seedance 2.0')
    await frame.click()
    await dock.getByRole('button', { name: '16:9', exact: true }).click()
    await page.keyboard.press('Escape')
    await dock.locator('[data-video-mode="frames"]').click()
    const first = dock.locator('[data-media-slot="firstFrame"]')
    await first.locator('input[type=file]').setInputFiles({
      name: 'first.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(first.locator('img')).toBeVisible()
    await choose('Seedance 2.5')
    await expect(frame).toContainText(/Auto|自动/)
    await frame.click()
    await dock.getByRole('button', { name: '16:9', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(dock.getByText(/Set the aspect ratio to Auto|使用首帧时/)).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('seedance-first-frame.png') })
    await expect(dockRun).toBeDisabled()
    await expect(cardRun).toHaveCount(0)
    await choose('Veo 3.1')
    await resizeWindow(1080, 720)
    await model.click()
    await expect(dock.locator('[data-picker=models] [popover]')).toBeInViewport({ ratio: 1 })
    await prompt.click()
    await expect(dock.locator('[data-picker=models] [popover]')).toBeHidden()
    await expect(duration).toBeInViewport()
    await expect(dock.getByTestId('node-run-button')).toBeInViewport()
  }, { mediaImport: true, asyncProviders: {} })
})

test('已有分区显示为普通分组，可以重命名、运行、复制、删除和解组', async () => {
  await withApp(async ({ openCanvas, page, prepareSections, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const ids = await prepareSections()
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const group = node(ids.assetsSectionId)
    const header = group.locator('[data-group-header=true]')
    const toolbar = page.locator(`[data-node-toolbar="${ids.assetsSectionId}"]`)
    await expect(header).toContainText('本集资产')
    await expect(group.locator('[data-action="toggle-collapse"]')).toBeVisible()
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await header.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Rename group|重命名分组/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox').fill('雨巷')
    await dialog.getByRole('button', { name: /^(Save|保存)$/ }).click()
    await expect(header).toContainText('雨巷')
    await header.click()
    await expect(toolbar.getByRole('button', { name: /Enter section|进入分区/ })).toHaveCount(0)
    await toolbar.getByRole('button', { name: /Run group|运行本组/ }).click()
    for (const id of [ids.leadAssetId, ids.sceneFrontId, ids.sceneSideId]) {
      await expect.poll(() => node(id).getByRole('img').first().evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    }
    await header.click()
    await page.keyboard.press('ControlOrMeta+d')
    const copies = page.locator('[data-group-header=true]').filter({ hasText: '雨巷' })
    await expect(copies).toHaveCount(2)
    const copy = page.locator(`.react-flow__node.selected:not([data-id="${ids.assetsSectionId}"])`).filter({ hasText: '雨巷' })
    await copy.locator('[data-group-header=true]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Delete|删除/ }).click()
    await expect(copies).toHaveCount(1)
    await header.click()
    await toolbar.getByRole('button', { name: /^(Ungroup|解组)$/ }).click()
    await expect(group).toHaveCount(0)
    for (const id of [ids.leadAssetId, ids.sceneFlowId, ids.sceneFrontId, ids.sceneSideId, ids.shotsSectionId, ids.freeNoteId]) {
      await expect(node(id)).toBeVisible()
    }
  }, { asyncProviders: {} })
})

test('文本节点支持画布内编辑与撤销，提示词支持插入资产与展开编辑，多选支持对齐，上传单击选中双击全屏', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    await expect(pane).toBeVisible()
    await expect(page.locator('.react-flow__attribution')).toHaveCount(0)
    const box = (await pane.boundingBox())!

    // Upload an image, verify single-click on image selects node and double-click opens viewer, then save as story asset.
    await page.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.28, { button: 'right' })
    const addMenu = page.locator('[data-canvas-add-menu]')
    const chooser = page.waitForEvent('filechooser')
    await addMenu.locator('[data-node-kind="local_upload"]').click()
    await (await chooser).setFiles({
      name: 'alley.png',
      mimeType: 'image/png',
      buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    const uploadNode = page.locator('.react-flow__node-local_upload')
    await expect(uploadNode).toBeVisible()
    await page.mouse.click(box.x + 24, box.y + box.height * 0.82)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    await uploadNode.locator('img').click()
    await expect(uploadNode).toHaveClass(/\bselected\b/)
    await expect(page.getByTestId('hua-media-viewer')).toHaveCount(0)
    await uploadNode.locator('img').dblclick()
    const viewer = page.getByTestId('hua-media-viewer')
    await expect(viewer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()

    await uploadNode.click({ button: 'right' })
    await expect(page.locator('[data-canvas-node-menu]')).toBeVisible()
    // Dismissing node menu with Escape restores canvas shortcut focus immediately.
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-canvas-node-menu]')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+a')
    await expect(uploadNode).toHaveClass(/\bselected\b/)

    await uploadNode.click({ button: 'right' })
    await page.locator('[data-action="save-asset"]').click()
    const assetDialog = await fillSceneAssetDialog(page, '雨巷街景')
    await assetDialog.locator('[type="submit"]').click()
    await expect(assetDialog).toHaveCount(0)

    // Create a text node and edit its body inline, then verify undo/redo.
    await page.mouse.click(box.x + 24, box.y + box.height * 0.82)
    await page.mouse.dblclick(box.x + box.width * 0.72, box.y + box.height * 0.64)
    await addMenu.locator('[data-node-kind="text"]').click()
    const textInput = page.locator('.react-flow__node-text textarea')
    await expect(textInput).toBeVisible()
    await textInput.fill('路灯暖光与积水倒影')
    await expect(page.locator('[data-sync="synced"]')).toHaveCount(1)
    const node = page.locator('.react-flow__node-text')
    await expect(node).toHaveClass(/\bselected\b/)
    const viewport = page.locator('.react-flow__viewport')
    const transform = await viewport.evaluate(element => element.style.transform)
    const bounds = (await textInput.boundingBox())!
    await page.getByRole('button', { name: /Close canvas|关闭画布/ }).click()
    await expect(node).toHaveCount(1)
    await expect(node).toBeHidden()
    await expect(uploadNode).toBeHidden()
    expect(await textInput.evaluate((input, { x, y }) => {
      input.focus()
      return input === document.activeElement || document.elementsFromPoint(x + 5, y + 5).includes(input)
    }, bounds)).toBe(false)
    await page.keyboard.press('Tab')
    expect(await page.locator('.react-flow :focus').count()).toBe(0)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('closed.png') })
    await page.getByRole('button', { name: /^(Open canvas|打开画布)$/ }).click()
    await expect(node).toBeVisible()
    await expect(node).toHaveClass(/\bselected\b/)
    await expect.poll(() => viewport.evaluate(element => element.style.transform)).toBe(transform)
    await page.mouse.click(box.x + 24, box.y + box.height * 0.82)
    await expect(textInput).toHaveValue('路灯暖光与积水倒影')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(textInput).toHaveValue('')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(textInput).toHaveValue('路灯暖光与积水倒影')
    await expect(page.locator('[data-sync="synced"]')).toHaveCount(1)

    // Create an image generation node, insert @雨巷街景 via prompt action, expand prompt dialog, and run.
    await pane.dblclick({ position: { x: box.width * 0.28, y: box.height * 0.42 } })
    await addMenu.locator('[data-node-kind="image_generation"]').click()
    const imgNode = page.locator('.react-flow__node-image_generation')
    const composer = page.getByTestId('generation-composer')
    const promptArea = composer.locator('textarea').first()
    await promptArea.fill('黄昏霓虹灯')
    await composer.locator('[data-action="insert-asset-ref"]').click()
    await page.getByRole('menuitem', { name: /@雨巷街景/ }).click()
    await expect(promptArea).toHaveValue(/黄昏霓虹灯 @雨巷街景/)

    await composer.locator('[data-action="expand-prompt"]').click()
    const promptDialog = page.getByRole('dialog')
    const expandedPrompt = promptDialog.locator('textarea')
    await expandedPrompt.fill('电影感冷暖对比定场镜头')
    await expandedPrompt.press('ControlOrMeta+Home')
    await promptDialog.getByRole('button', { name: '@雨巷街景', exact: true }).click()
    await expect(expandedPrompt).toHaveValue('@雨巷街景 电影感冷暖对比定场镜头')
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`prompt-${colorScheme}.png`) })
    }
    await promptDialog.getByRole('button', { name: /^(Close|关闭)$/ }).last().click()
    await expect(promptArea).toHaveValue('@雨巷街景 电影感冷暖对比定场镜头')

    await page.getByTestId('node-run-button').click()
    await expect(imgNode.locator('img').first()).toBeVisible()
    await imgNode.locator('img').first().dblclick()
    await expect(viewer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()

    // Open task history and ensure its bottom clears the viewport controls.
    await imgNode.click()
    await page.locator('[data-node-toolbar]').getByRole('button').first().click()
    const history = page.locator('[data-node-history]')
    await expect(history).toBeVisible()
    const historyBox = (await history.boundingBox())!
    const controlsBox = (await page.getByRole('button', { name: /shortcuts|快捷键/i }).boundingBox())!
    expect(historyBox.y + historyBox.height).toBeLessThanOrEqual(controlsBox.y)
    await history.locator('header button').click()

    // Select all 3 nodes and align their top edges in one undoable batch.
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await page.waitForTimeout(300)
    await page.keyboard.press('ControlOrMeta+a')
    const alignBtn = page.locator('[data-canvas-selection-bar] [data-action="align-nodes"]')
    await expect(alignBtn).toBeVisible()
    const beforeTops = await page.locator('.react-flow__node').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)))
    expect(new Set(beforeTops).size).toBeGreaterThan(1)
    await alignBtn.click()
    await page.getByRole('menuitem', { name: /^(Align top|顶对齐)$/ }).click()
    await expect.poll(async () => {
      const tops = await page.locator('.react-flow__node').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)))
      return Math.max(...tops) - Math.min(...tops)
    }).toBeLessThanOrEqual(2)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => {
      const tops = await page.locator('.react-flow__node').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)))
      return new Set(tops).size
    }).toBeGreaterThan(1)

    // Keyboard shortcuts dialog lists Select all, Copy, and Paste.
    await page.getByRole('button', { name: /shortcuts|快捷键/i }).click()
    const guide = page.locator('dialog[open]')
    await expect(guide).toContainText(/Select all nodes|全选节点/)
    await expect(guide).toContainText(/Paste nodes or media|粘贴节点或素材/)
    await page.keyboard.press('Escape')
  }, { asyncProviders: {}, mediaImport: true })
})

test('展开正文和视频提示词，选字、复制、撤销并在重启后恢复内容', async () => {
  test.setTimeout(150_000)
  await withApp(async ({ page, openCanvas, resizeWindow, restart, reopenCanvas }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const add = page.getByRole('button', { name: '新建节点' })
    await add.click()
    await page.locator('[data-node-kind="text"]').click()
    const node = page.locator('.react-flow__node-text')
    const inline = node.locator('textarea')
    await inline.fill('雨巷里的路灯')
    const original = await node.boundingBox()
    const box = (await inline.boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 18)
    await page.mouse.down()
    await page.mouse.move(box.x + 68, box.y + 18, { steps: 6 })
    await page.mouse.up()
    const selection = await inline.evaluate((input: HTMLTextAreaElement) => input.value.slice(input.selectionStart, input.selectionEnd))
    expect(selection.length).toBeGreaterThan(0)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selection)
    expect(await node.boundingBox()).toEqual(original)

    const dialog = page.getByRole('dialog')
    const field = dialog.locator('textarea')
    await node.locator('header strong').dblclick()
    await expect(field).toHaveValue('雨巷里的路灯')
    await expect(field).toHaveCSS('font-size', '15px')
    await expect(dialog).toHaveCSS('width', '960px')
    const body = Array.from({ length: 12 }, (_, i) =>
      `第${i + 1} 镜　雨巷 · 夜\n雨刚停，路灯在积水中映出一条金色的小径。林晚收起伞，侧耳听远处的脚步声。\n镜头沿石板路缓慢向前，停在一扇半开的木门前。`
    ).join('\n\n')
    await field.fill(body)
    await expect(dialog.getByText(`${Array.from(body).length} 字`)).toBeVisible()
    expect(await field.evaluate(input => input.scrollHeight > input.clientHeight)).toBe(true)
    await dialog.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(field).toHaveValue('雨巷里的路灯')
    await field.press('ControlOrMeta+Shift+z')
    await expect(field).toHaveValue(body)
    await dialog.getByRole('button', { name: '复制全文' }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(body)
    await page.keyboard.press('Escape')
    await expect(inline).toHaveValue(body)
    await expect(node.getByRole('button', { name: '展开全文' })).toBeVisible()
    const capture = async (name: string) => {
      await page.mouse.move(1, 1)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`${name}-${colorScheme}.png`) })
      }
    }
    expect(await inline.evaluate(el => el.clientHeight % parseFloat(getComputedStyle(el).lineHeight))).toBe(0)
    await expect(inline).not.toHaveCSS('mask-image', 'none')
    await capture('card')
    await node.locator('[data-action="expand-text"]').click()
    await expect(field).toHaveValue(body)
    await field.press('ControlOrMeta+Home')
    await capture('text')
    await page.keyboard.press('Escape')

    // 分开放置两张卡片，重启后无需依赖选中节点的层级。
    const pane = (await page.locator('.react-flow__pane').boundingBox())!
    await page.mouse.dblclick(pane.x + pane.width * 0.18, pane.y + pane.height * 0.32)
    await page.getByRole('menuitem', { name: /生成视频/ }).click()
    const composer = page.getByTestId('generation-composer')
    await composer.locator('[data-action="expand-prompt"]').click()
    const prompt = '跟拍林晚收起伞，镜头移向映着路灯的石板路。'
    await field.fill(prompt)
    await page.keyboard.press('Escape')
    await expect(composer.locator('textarea')).toHaveValue(prompt)
    await expect(page.locator('[data-sync="synced"]')).toHaveCount(1)
    const next = await restart()
    await reopenCanvas()
    await expect(next.locator('.react-flow__node-text textarea')).toHaveValue(body)
    await next.locator('.react-flow__node-video_generation').click()
    await expect(next.getByTestId('generation-composer').locator('textarea')).toHaveValue(prompt)
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})
