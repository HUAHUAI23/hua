/** Connecting images and shots to video nodes: the use is decided on drop and can be changed in the node form. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Locator, type Page } from 'playwright/test'
import { beginConnection, replaceUpload, selectUploadToolbar } from './helpers/canvas.ts'
import { cropFixture } from './helpers/image-crop.ts'
import { expandSidebar } from './helpers/sidebar.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { withApp } from './fixtures.ts'
import { MOCK_PNG_BASE64 } from './fixtures/three-shot-media.ts'

/** A point of the canvas pane given as fractions of its size. */
async function panePoint(page: Page, x: number, y: number) {
  const box = await page.locator('.react-flow__pane').boundingBox()
  if (!box) throw new Error('Canvas pane is not visible')
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

async function clearSelection(page: Page) {
  await page.locator('[data-canvas-surface]').press('Escape')
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
}

async function addVideo(page: Page, x: number, y: number) {
  const nodes = page.locator('.react-flow__node-video_generation')
  const count = await nodes.count()
  const point = await panePoint(page, x, y)
  await page.mouse.dblclick(point.x, point.y)
  await page.locator('[data-canvas-add-menu] [data-node-kind="video_generation"]').click()
  await expect(nodes).toHaveCount(count + 1)
  const id = await nodes.nth(count).getAttribute('data-id')
  return page.locator(`.react-flow__node[data-id="${id}"]`)
}

async function dropImage(page: Page, name: string, base64: string, x: number, y: number) {
  const point = await panePoint(page, x, y)
  await page.locator('.react-flow__pane').evaluate((element, data) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([Uint8Array.from(atob(data.base64), char => char.charCodeAt(0))], data.name, { type: 'image/png' }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientX: data.x, clientY: data.y }))
  }, { name, base64, ...point })
  const node = page.locator('.react-flow__node-local_upload').filter({ hasText: name })
  await expect(node.locator('img')).toBeVisible()
  return node
}

/** Drag from the output of one node and release on the body of another, away from its handles. */
async function dragOnto(page: Page, source: Locator, target: Locator) {
  await source.hover()
  await beginConnection(source.locator('[data-handle-id="output"]'))
  const box = await target.boundingBox()
  if (!box) throw new Error('Drop target is not visible')
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 12 })
  await page.mouse.up()
}

async function screenshots(page: Page, resizeWindow: (width: number, height: number) => Promise<unknown>, name: string) {
  await page.evaluate(async () => {
    await Promise.all(Array.from(document.images, img => img.complete ? undefined : img.decode().catch(() => undefined)))
  })
  for (const width of [1440, 1100]) {
    await resizeWindow(width, 900)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(200)
      await page.screenshot({ path: test.info().outputPath(`${name}-${width}-${colorScheme}.png`), animations: 'disabled' })
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await resizeWindow(1440, 900)
}

async function expectToolbarBelow(toolbar: Locator, content: Locator) {
  await expect.poll(async () => {
    const box = await content.boundingBox()
    const actions = await toolbar.boundingBox()
    return box && actions && actions.y >= box.y + box.height
  }).toBe(true)
}

test('图片拖到生视频节点依次成为首帧和尾帧，切换到参考后仍然保留', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    // Leave room below the card for the toolbar and the video composer together.
    await page.getByRole('button', { name: /^(Zoom out|缩小)$/ }).click()
    await expect(page.getByRole('button', { name: /Zoom percentage|缩放百分比/ })).toHaveText('83%')
    const video = await addVideo(page, 0.76, 0.19)
    const toolbar = page.locator('[data-node-toolbar]')
    await expectToolbarBelow(toolbar, video)
    await clearSelection(page)
    const start = await dropImage(page, 'start.png', MOCK_PNG_BASE64.scene, 0.25, 0.18)
    const end = await dropImage(page, 'end.png', MOCK_PNG_BASE64.shot1, 0.25, 0.6)
    await clearSelection(page)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expect(video.locator('[data-side="target"]')).toHaveCount(1)
    for (const node of [video, start, end]) await expect(node.locator('[data-side="source"]')).toHaveCount(1)

    const edge = (slot: string) => page.locator(`g[data-edge-slot="${slot}"]`)
    await dragOnto(page, start, video)
    await expect(edge('firstFrame')).toHaveCount(1)
    await dragOnto(page, end, video)
    await expect(edge('lastFrame')).toHaveCount(1)
    await expect(edge('firstFrame')).toHaveCount(1)

    await clearSelection(page)
    await video.click({ position: { x: 32, y: 24 } })
    const dock = page.getByTestId('generation-composer')
    await expect(dock.locator('[data-media-slot="firstFrame"] img')).toBeVisible()
    await expect(dock.locator('[data-media-slot="lastFrame"] img')).toBeVisible()
    await expect(toolbar).toHaveAttribute('data-node-toolbar', (await video.getAttribute('data-id'))!)
    await screenshots(page, resizeWindow, 'frames')

    await dock.locator('[data-video-mode="references"]').click()
    await expect(dock.locator('[data-media-slot="referenceImages"] img')).toHaveCount(2)
    await expect(edge('referenceImages')).toHaveCount(2)
    await expect(edge('firstFrame')).toHaveCount(0)
    await screenshots(page, resizeWindow, 'references')

    // Changing the mode is one step to undo, and one image can be given a specific use.
    await clearSelection(page)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(edge('firstFrame')).toHaveCount(1)
    await expect(edge('lastFrame')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(edge('referenceImages')).toHaveCount(2)
    await video.click({ position: { x: 32, y: 24 } })
    const image = dock.locator('[data-media-slot="referenceImages"] [data-action="media-use"]').first()
    await image.click()
    await dock.locator('[popover]:popover-open [data-use="firstFrame"]').click()
    await expect(edge('firstFrame')).toHaveCount(1)
    await expect(page.locator('.react-flow__edge')).toHaveCount(2)
  }, { mediaImport: true, asyncProviders: {} })
})

test('上传素材替换两次后切回旧版，撤销与重启保留连线和生视频首帧', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow, providerReplay, restart, reopenCanvas }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const dock = page.getByTestId('generation-composer')
    const video = await addVideo(page, 0.75, 0.3)
    await dock.getByLabel(/^(Prompt|提示词)$/).fill('船驶入港口')
    await clearSelection(page)
    await dropImage(page, 'harbour.png', MOCK_PNG_BASE64.scene, 0.25, 0.25)
    const upload = page.locator('.react-flow__node-local_upload')
    const id = await upload.getAttribute('data-id')
    const activeMedia = async () => {
      const src = await upload.locator('article img').getAttribute('src')
      const mediaId = src?.split('?')[0].split('/').at(-1)
      if (!mediaId) throw new Error('Missing upload preview URL')
      return mediaId
    }
    const mediaIds = [await activeMedia()]
    await clearSelection(page)
    await dragOnto(page, upload, video)
    await expect(page.locator('g[data-edge-slot="firstFrame"]')).toHaveCount(1)
    const stale = video.getByTestId('node-stale-badge')
    async function run(count: number, expected: string) {
      await clearSelection(page)
      await video.click({ position: { x: 32, y: 24 } })
      await dock.getByTestId('node-run-button').click()
      await expect.poll(() => providerReplay?.videoRequests.length).toBe(count)
      expect(providerReplay?.videoRequests[count - 1]?.body.content).toContainEqual({
        type: 'image_url', role: 'first_frame', image_url: { url: `https://provider.replay.invalid/inputs/${expected}` },
      })
      await expect(video.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(stale).toHaveCount(0)
      await clearSelection(page)
    }
    await run(1, mediaIds[0])
    // Near the top edge the hovering toolbar must clear the caption, then the version strip.
    const actions = page.locator(`[data-node-toolbar="${id}"]`)
    await upload.hover()
    await expectToolbarBelow(actions, upload.locator('footer'))
    for (const [index, buffer] of [cropFixture(), Buffer.from(MOCK_PNG_BASE64.shot2, 'base64')].entries()) {
      await replaceUpload(upload, { name: 'harbour.png', mimeType: 'image/png', buffer })
      await expect(upload.locator('[data-node-version]')).toHaveText('v' + String(index + 2))
      await expectToolbarBelow(actions, upload.getByTestId('node-version-gallery'))
      await expect(upload).toHaveAttribute('data-id', id!)
      const updated = /^(Media updated|素材已更新)$/
      await expect(stale).toHaveText(updated)
      await expect(stale).toHaveAttribute('title', updated)
      await expect(video.getByTestId('node-stale-reason')).toHaveText(updated)
      mediaIds.push(await activeMedia())
    }
    await screenshots(page, resizeWindow, 'upload-versions')
    await clearSelection(page)
    await upload.getByTestId('version-select-upload:0').click()
    await expect(stale).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(upload.locator('[data-node-version]')).toHaveText('v3')
    await expect(stale).toBeVisible()
    await upload.getByTestId('version-select-upload:1').click()
    await expect(upload.locator('[data-node-version]')).toHaveText('v2')
    expect(providerReplay?.videoRequests).toHaveLength(1)
    expect(new Set(mediaIds).size).toBe(3)
    expect(await activeMedia()).toBe(mediaIds[1])
    await run(2, mediaIds[1])
    const next = await restart()
    await resizeWindow(1440, 900)
    await reopenCanvas()
    const restored = next.locator('.react-flow__node-local_upload')
    await expect(restored).toHaveAttribute('data-id', id!)
    await expect(restored.getByTestId('version-select-upload:1')).toHaveAttribute('aria-pressed', 'true')
    await expect(restored.getByTestId('node-version-gallery').getByRole('button')).toHaveCount(3)
    await expect(next.locator('g[data-edge-slot="firstFrame"]')).toHaveCount(1)
    await expect(next.getByTestId('node-stale-badge')).toHaveCount(0)
    await expect(restored.locator('article img')).toHaveAttribute('src', new RegExp(mediaIds[1]))
    await expect(next.locator('.react-flow__node-video_generation [data-node-version]')).toHaveText('v2')
    await next.locator('.react-flow__node img').evaluateAll(async images => {
      await Promise.all(images.map(image => (image as HTMLImageElement).decode()))
    })
    await next.screenshot({ path: test.info().outputPath('upload-restored.png'), animations: 'disabled' })

    const toolbar = await selectUploadToolbar(restored)
    await toolbar.getByRole('button', { name: /^(Crop|裁切)$/ }).click()
    await next.locator('[data-crop-aspect="1:1"]').click()
    await expect(next.getByTestId('crop-dimensions')).toHaveText('720 × 720 px')
    await next.getByTestId('crop-confirm-button').click()
    await expect(restored.locator('[data-node-version]')).toHaveText('v4')
    await expect(next.getByTestId('node-stale-badge')).toHaveText(/^(Media updated|素材已更新)$/)
    await restored.getByTestId('version-select-upload:1').click()
    await expect(next.getByTestId('node-stale-badge')).toHaveCount(0)
    expect(providerReplay?.videoRequests).toHaveLength(2)
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 0 } })
})

test('视频拖到新的视频节点成为接续，一起运行时等待上一段并以其尾帧开场，上一段换版本后提示过期', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow, providerReplay }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const dock = page.getByTestId('generation-composer')
    const prompt = dock.getByLabel(/^(Prompt|提示词)$/)
    const first = await addVideo(page, 0.25, 0.3)
    await prompt.fill('木船驶入雾中的港口')
    await clearSelection(page)
    const second = await addVideo(page, 0.75, 0.3)
    await prompt.fill('船头灯光照亮栈桥')
    await clearSelection(page)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()

    await dragOnto(page, first, second)
    const continuation = page.locator('g[data-edge-kind="continuation"]')
    await expect(continuation).toHaveCount(1)
    await expect(second.getByTestId('video-continuation-run-together')).toBeVisible()

    // The form names the use and swaps it; each swap is one step to undo.
    await clearSelection(page)
    await second.click({ position: { x: 32, y: 24 } })
    await expect(dock.locator('[data-continuation-source]')).toBeVisible()
    await screenshots(page, resizeWindow, 'continuation')
    await dock.locator('[data-action="use-reference-video"]').click()
    await expect(continuation).toHaveCount(0)
    await expect(page.locator('[data-edge-slot="referenceVideos"]')).toHaveCount(1)
    await clearSelection(page)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(continuation).toHaveCount(1)

    await clearSelection(page)
    // The edge can return before the Host acknowledges undo. While saving, Ctrl+A selects page text.
    const surface = page.locator('[data-canvas-surface]')
    await expect(surface.locator('[data-sync]')).toHaveAttribute('data-sync', 'synced')
    await surface.press('ControlOrMeta+a')
    const selection = surface.locator('[data-canvas-selection-bar]')
    await expect(selection).toHaveAttribute('data-selected-count', '2')
    await selection.locator('[data-action="group"]').click()
    const group = page.locator('.react-flow__node-node_group')
    await expect(group).toHaveCount(1)
    await expect(continuation).toHaveCount(1)
    await group.locator('[data-action="run-group"]').click()
    await second.click({ position: { x: 32, y: 24 } })
    const inputs = dock.locator('[data-submission]')
    await expect(inputs).toContainText('船头灯光照亮栈桥')
    await expect(inputs).toContainText(/Input not ready|素材未就绪/)
    await expect.poll(() => providerReplay?.videoRequests.length).toBe(1)
    expect(JSON.stringify(providerReplay?.videoRequests[0]?.body.content)).toContain('木船驶入雾中的港口')
    await expect(first.locator('[data-run-status="succeeded"]').first()).toBeVisible()
    await expect.poll(() => providerReplay?.videoRequests.length).toBe(2)
    expect(providerReplay?.videoRequests[1]?.body.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: expect.stringContaining('船头灯光照亮栈桥') }),
      expect.objectContaining({ type: 'image_url', role: 'first_frame' }),
    ]))
    await expect(inputs.locator('img')).toHaveCount(1)
    await expect(second.locator('[data-run-status="succeeded"]').first()).toBeVisible()
    await expect(second.getByTestId('video-continuation-preview')).toHaveAttribute('data-continuation-state', 'ready')
    await expect(second.getByTestId('node-stale-badge')).toHaveCount(0)

    await clearSelection(page)
    // The replay returns a different clip for the new version of the first shot.
    await first.click({ position: { x: 32, y: 24 } })
    await dock.getByTestId('node-run-button').click()
    await expect.poll(() => providerReplay?.videoRequests.length).toBe(3)
    await expect(second.getByTestId('node-stale-badge')).toBeVisible()
    await screenshots(page, resizeWindow, 'stale')
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 1, videoClips: [1, 1, 2] } })
})

function registrationCheck(settings: Locator) {
  return settings.getByRole('button', { name: /^Asset review / }).getByRole('img', { name: 'Available' })
}

async function openMediaRegistration(page: Page, status: string) {
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const service = settings.getByRole('button', { name: /^volcengine\b/ })
  await expect(service).toContainText('Video · Asset review')
  await service.click()
  await expect(settings.getByRole('heading', { name: 'volcengine', level: 1 })).toBeVisible()
  await settings.getByRole('button', { name: `Asset review ${status}`, exact: true }).click()
  return settings
}

test('素材备案：人脸被拦后配置，从原节点重试，重启后继续，停止与拒绝均不提交视频', async () => {
  test.setTimeout(180_000)
  const decision = test.info().outputPath('decision')
  const uploads = test.info().outputPath('uploads')
  const prompt = '关闭再开启真人模式，重试失败的备案，告诉我删除可用备案的影响。'
  const confirm = '确认删除刚才预览的备案。'
  let toRemove = ''
  let confirmation = ''
  const llm = ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, blocks => {
    const calls = collectInvocations(blocks)
    const failed = calls.find(call => !call.ok)
    if (failed) return '工具失败 ' + failed.name + ' ' + failed.text
    if (blocks.some(block => block.text?.includes(confirm))) {
      if (calls.at(-1)?.input?.confirmation) return '已按确认删除。'
      return { name: 'delete_media_review', input: { id: toRemove, confirmation } }
    }
    if (!blocks.some(block => block.text?.includes(prompt))) return '好的'
    if (calls.length < 2) return { name: 'canvas_set_real_person_mode', input: { enabled: calls.length === 1 } }
    if (calls.length === 2) return { name: 'list_media_reviews', input: {} }
    if (calls.length === 3) {
      const rows = JSON.parse(calls[2]!.text) as { id: string; state: string }[]
      toRemove = rows.find(row => row.state === 'ready')!.id
      return { name: 'retry_media_review', input: { id: rows.find(row => row.state === 'rejected')!.id } }
    }
    if (calls.length === 4) return { name: 'delete_media_review', input: { id: toRemove } }
    confirmation = (JSON.parse(calls[4]!.text) as { confirmation: string }).confirmation
    return '将删除厂商副本和本机备案，是否确认？'
  })
  await writeFile(decision, 'processing')
  const patch = `
- id: hua-media-review
  config:
    pollMs: 250
    cleanupMs: 500
- insert:
    - id: studio-review
      name: ${JSON.stringify(join(import.meta.dirname, 'media-review-plugin.mjs'))}
      config:
        decision: ${JSON.stringify(decision)}
        uploads: ${JSON.stringify(uploads)}
`
  await withApp(async ({ openCanvas, page, resizeWindow, providerReplay, restart, reopenCanvas, home, chat }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const panel = page.getByRole('dialog', { name: 'Canvas settings' })
    await page.getByRole('button', { name: 'Canvas settings', exact: true }).click()
    await expect(panel.getByRole('switch', { name: 'Real person mode' })).toBeDisabled()
    await page.keyboard.press('Escape')
    const video = await addVideo(page, 0.72, 0.27)
    const id = await video.getAttribute('data-id')
    const dock = page.getByTestId('generation-composer')
    await dock.getByLabel('Prompt', { exact: true }).fill('A rider crosses the bridge')
    await clearSelection(page)
    const first = await dropImage(page, 'bridge.png', MOCK_PNG_BASE64.scene, 0.22, 0.24)
    await dragOnto(page, first, video)
    await expect(page.locator('g[data-edge-slot="firstFrame"]')).toHaveCount(1)
    await clearSelection(page)
    await video.click({ position: { x: 32, y: 24 } })
    await dock.getByTestId('node-run-button').click()
    const retry = video.getByRole('button', { name: 'Enable real person mode and retry' })
    await video.getByRole('button', { name: 'Set up media registration' }).click()
    const settings = await openMediaRegistration(page, 'Not configured')
    const provider = settings.getByRole('button', { name: /^Registration provider / })
    const review = settings.getByRole('button', { name: /^Asset review / })
    const videoSummary = settings.getByText('Video', { exact: true })
    const left = (el: Element) => el.getBoundingClientRect().left
    expect(await review.getByText('Not configured').evaluate(left)).toBe(await videoSummary.evaluate(el => el.nextElementSibling!.getBoundingClientRect().left))
    const right = (el: Element) => el.getBoundingClientRect().right
    expect(await provider.evaluate(right)).toBeLessThanOrEqual(await review.evaluate(right))
    await provider.click()
    await page.getByRole('menuitem', { name: 'Studio', exact: true }).click()
    const more = settings.getByText('More settings', { exact: true })
    await more.click()
    await expect(settings.getByLabel('Relay bucket name', { exact: true })).toHaveValue('auto')
    await expect(settings.getByText('Enter auto to find a bucket automatically')).toBeVisible()
    await expect(settings.getByLabel('When no bucket is available', { exact: true })).toContainText('Do not create a bucket')
    await more.click()
    await settings.getByLabel('Project code').fill('blocked')
    await settings.getByLabel('Studio key', { exact: true }).fill('mock-review-token')
    const save = settings.getByRole('button', { name: 'Check and save' })
    await save.click()
    await expect(settings.getByText('Unavailable. Check service and storage permissions.')).toBeVisible()
    await settings.getByLabel('Project code').fill('empty')
    await save.click()
    await expect(settings.getByText(/No private relay bucket found/)).toBeVisible()
    await expect(settings.getByText(/Creating a bucket incurs/).filter({ visible: true })).toBeVisible()
    await screenshots(page, resizeWindow, 'missing-bucket')
    await settings.getByRole('button', { name: 'Create private bucket' }).click()
    await expect(registrationCheck(settings)).toBeVisible({ timeout: 10_000 })
    await expect(settings.getByLabel('Studio key', { exact: true })).toHaveValue('')
    await settings.getByRole('button', { name: 'Check again' }).click()
    await expect(registrationCheck(settings)).toBeVisible({ timeout: 10_000 })
    await screenshots(page, resizeWindow, 'registration')
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await retry.click()
    await expect(video.getByTestId('node-run-bar')).toContainText('Registering media 0/1')
    await expect(dock.getByTestId('inspector-status')).toHaveText('Registering media 0/1')
    const zoom = page.getByRole('button', { name: 'Zoom percentage' })
    const box = (await video.boundingBox())!
    const center = await panePoint(page, 0.5, 0.42)
    const pan = await panePoint(page, 0.85, 0.53)
    await page.mouse.move(pan.x, pan.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(pan.x + center.x - box.x - box.width / 2, pan.y + center.y - box.y - box.height / 2, { steps: 8 })
    await page.mouse.up({ button: 'middle' })
    await zoom.click()
    await page.getByRole('button', { name: '100%', exact: true }).click()
    await expect(zoom).toHaveText('100%')
    await page.mouse.move(1, 1)
    await expect(video.getByTestId('node-run-bar')).toBeInViewport({ ratio: 1 })
    await screenshots(page, resizeWindow, 'progress')
    await page.getByRole('button', { name: 'Fit view', exact: true }).click()
    await expect.poll(async () => (await readFile(uploads, 'utf8')).trim().split('\n').length).toBe(1)
    const checkPending = async () => {
      expect(providerReplay?.videoRequests).toHaveLength(0)
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        const task = db.prepare('SELECT status, error_code, error_detail FROM gen_tasks ORDER BY created_at DESC LIMIT 1').get()
        expect(task).toEqual({ status: 'queued', error_code: null, error_detail: null })
      } finally { db.close() }
    }
    const next = await restart(undefined, checkPending)
    await resizeWindow(1440, 900)
    await reopenCanvas()
    await checkPending()
    const restored = next.locator(`.react-flow__node[data-id="${id}"]`)
    await expect(restored.getByTestId('node-run-bar')).toContainText('Registering media 0/1')
    await writeFile(decision, 'ready')
    await expect(restored.locator('[data-run-status="succeeded"]').first()).toBeVisible()
    expect((await readFile(uploads, 'utf8')).trim().split('\n')).toHaveLength(1)
    expect(providerReplay?.videoRequests).toHaveLength(1)
    expect(JSON.stringify(providerReplay?.videoRequests[0]?.body.content)).toContain('asset://')
    await next.getByRole('button', { name: 'Canvas settings', exact: true }).click()
    await expect(next.getByRole('switch', { name: 'Real person mode' })).toBeChecked()
    await next.keyboard.press('Escape')
    await writeFile(decision, 'processing')
    await clearSelection(next)
    const end = await dropImage(next, 'end.png', MOCK_PNG_BASE64.shot1, 0.2, 0.68)
    await clearSelection(next)
    await next.getByRole('button', { name: 'Fit view', exact: true }).click()
    await expect(end.locator('[data-side="source"]')).toHaveCount(1)
    await dragOnto(next, end, restored)
    await expect(next.locator('g[data-edge-slot="lastFrame"]')).toHaveCount(1)
    await clearSelection(next)
    await restored.click({ position: { x: 32, y: 24 } })
    const composer = next.getByTestId('generation-composer')
    await composer.getByTestId('node-run-button').click()
    await expect(restored.getByTestId('node-run-bar')).toContainText('Registering media 1/2')
    await composer.getByTestId('node-cancel-button').click()
    await expect(restored.getByTestId('node-run-badge')).toHaveAttribute('data-run-status', 'cancelled')
    await writeFile(decision, 'denied')
    await composer.getByTestId('node-run-button').click()
    await expect(restored.getByTestId('node-run-bar')).toContainText('Image 2 · Check the provider permissions')
    const openSettings = next.getByRole('button', { name: 'Canvas settings', exact: true })
    await openSettings.click()
    const toggle = next.getByRole('switch', { name: 'Real person mode' })
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).toBeDisabled()
    await next.getByRole('dialog', { name: 'Canvas settings' }).getByRole('button', { name: 'Set up media registration' }).click()
    const models = await openMediaRegistration(next, 'Unavailable. Check service and storage permissions.')
    await expect(models.getByRole('button', { name: /^Registration provider / })).toHaveText('Studio')
    await models.getByRole('button', { name: 'Check again' }).click()
    await expect(registrationCheck(models)).toBeVisible()
    await next.keyboard.press('Escape')
    await openSettings.click()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await next.keyboard.press('Escape')
    expect(providerReplay?.videoRequests).toHaveLength(1)
    await writeFile(decision, 'rejected')
    await composer.getByTestId('node-run-button').click()
    await expect(restored.getByTestId('node-run-bar')).toContainText('Image 2 · The provider gave no reason.')
    expect(providerReplay?.videoRequests).toHaveLength(1)
    async function openManager() {
      await expandSidebar(next)
      await next.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets', exact: true }).click()
      await next.getByTestId('hua-library').getByRole('button', { name: 'Media registrations' }).click()
    }
    const manager = next.getByRole('dialog', { name: 'Media registrations' })
    const registrations = manager.getByRole('article')
    const registration = (state: string) => registrations.filter({ has: next.getByText(state, { exact: true }) })
    const failed = registration('Failed')
    const rejected = registration('Rejected')
    await openManager()
    await expect(registration('Available')).toBeVisible()
    await expect(failed.getByText(/Check the provider permissions/)).toBeVisible()
    await expect(rejected.getByText(/Used in · Untitled canvas/)).toBeVisible()
    await expect(rejected.getByText('The provider gave no reason.')).toBeVisible()
    await screenshots(next, resizeWindow, 'registrations')
    await next.keyboard.press('Escape')
    await reopenCanvas()
    await chat(prompt)
    await expect(next.getByText('将删除厂商副本和本机备案，是否确认？', { exact: true }).first()).toBeVisible()
    expect(confirmation).toBeTruthy()
    const count = () => {
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        return db.prepare('SELECT id FROM media_review_records WHERE id=?').get(toRemove)
      } finally { db.close() }
    }
    expect(count()).toBeTruthy()
    await chat(confirm)
    await expect(next.getByText('已按确认删除。', { exact: true }).first()).toBeVisible()
    expect(count()).toBeUndefined()
    await openManager()
    await expect(registration('Available')).toHaveCount(0)
    await expect(rejected.getByText(/Used in · Untitled canvas/)).toBeVisible()
    const retryFailed = failed.getByRole('button', { name: 'Retry', exact: true })
    await expect(retryFailed).toBeEnabled()
    await writeFile(decision, 'processing')
    await rejected.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(registration('In review')).toBeVisible()
    await expect(failed).toBeVisible()
    await expect(retryFailed).toHaveCount(0)
    await writeFile(decision, 'ready')
    await expect(registration('Available')).toBeVisible()
    await expect(registrations).toHaveCount(2)
    await writeFile(decision, 'deny-delete')
    await registration('Available').getByRole('button', { name: 'Delete', exact: true }).click()
    const deletion = next.getByRole('dialog', { name: 'Delete registration?' })
    await deletion.getByRole('button', { name: 'Delete', exact: true }).click()
    const refused = registration('Provider refused deletion')
    await expect(refused.getByText('The account lacks delete permission.')).toBeVisible()
    await expect(refused.getByRole('button', { name: 'Retry deletion' })).toBeEnabled()
    await screenshots(next, resizeWindow, 'deletion-refused')
    await refused.getByRole('button', { name: 'Remove local record only' }).click()
    await expect(deletion.getByText(/The provider copy remains/)).toBeVisible()
    await deletion.getByRole('button', { name: 'Cancel' }).click()
    await refused.getByRole('button', { name: 'Remove local record only' }).click()
    await deletion.getByRole('button', { name: 'Remove local record only' }).click()
    await expect(registrations).toHaveCount(1)
    await expect(retryFailed).toBeEnabled()
    await writeFile(decision, 'ready')
    await failed.getByRole('button', { name: 'Delete', exact: true }).click()
    await deletion.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(manager.getByText('No media registrations')).toBeVisible()
    expect(providerReplay?.videoRequests).toHaveLength(1)
  }, { mediaImport: true, patch, llm, asyncProviders: { videoPollsBeforeSuccess: 1, requireRegisteredImage: true } })
})
