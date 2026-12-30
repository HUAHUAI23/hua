/** The library uses local media files without creating a story or a canvas. */
import { execFileSync } from 'node:child_process'
import { expandSidebar } from './helpers/sidebar.ts'
import { join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { MOCK_PNG_BASE64, SAMPLE_SHOT_METADATA, SAMPLE_SHOT_MP4_PATH } from './fixtures/three-shot-media.ts'
import { checkNarrowAudio, expectDecoded, uploadAndSeekVideo } from './helpers/media.ts'

async function openLibrary(page: Page) {
  await expandSidebar(page)
  return page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets', exact: true }).click()
}

test('全局资产上传大视频，首次预览可拖动并继续播放', async () => {
  await withApp(async ({ page, home }) => {
    await uploadAndSeekVideo(page, home)
  }, { mediaImport: true })
})

test('全局资产上传、搜索、按来源和类型筛选，重启后预览并随草稿发送图片、视频和音频', async () => {
  test.setTimeout(150_000)
  const submitted: string[] = []
  await withApp(async app => {
    await app.resizeWindow(1024, 700)
    await expect(app.page.getByRole('button', { name: 'Unpin Assets from sidebar', exact: true })).toBeAttached()
    await openLibrary(app.page)
    const library = app.page.getByTestId('hua-library')
    const button = (name: string) => library.getByRole('button', { name, exact: true })
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
    const chooser = app.page.waitForEvent('filechooser')
    await button('Upload').click()
    const file = { name: 'Harbor.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') }
    const root = process.env.HUA_FFMPEG_ROOT!
    const voice = join(app.home, 'Voice.wav')
    execFileSync(join(root, 'bin/ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=5', voice],
      { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
    await (await chooser).setFiles([
      file, file,
      { name: 'Harbor.mp4', mimeType: 'video/mp4', buffer: await readFile(SAMPLE_SHOT_MP4_PATH) },
      { name: 'Voice.wav', mimeType: 'audio/wav', buffer: await readFile(voice) },
    ])
    await expect(library.getByRole('listitem')).toHaveCount(3)
    await expect(library.locator('audio')).toHaveCount(1)
    for (const width of [158, 163]) await checkNarrowAudio(library.locator('[data-audio-player]'), width)
    await library.getByRole('searchbox').fill('harbor')
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await expectDecoded(library.getByTestId('hua-library-image').locator('img'), 'thumb', 1)
    await button('Videos').click()
    const video = library.getByTestId('hua-library-video')
    await expect(video).toContainText(/\d+:\d\d/u)
    await expectDecoded(video.locator('img'), 'thumb', SAMPLE_SHOT_METADATA.width)
    await library.getByRole('button', { name: /^Source /u }).click()
    await app.page.getByRole('menuitem', { name: 'Generated' }).click()
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
    await button('Clear filters').click()
    await expect(library.getByRole('listitem')).toHaveCount(3)
    await app.restart()
    await openLibrary(app.page)
    await app.page.getByRole('button', { name: 'Harbor.png', exact: true }).click()
    const details = app.page.getByRole('dialog', { name: 'Asset details' })
    await expect(details.getByRole('img')).toHaveJSProperty('naturalWidth', 1)
    await expect(details).toContainText('Not recorded')
    await details.getByRole('button', { name: 'Save as…' }).click()
    await expect.poll(() => readFile(join(app.home, 'download.png'), 'base64').catch(() => '')).toBe(MOCK_PNG_BASE64.scene)
    await app.page.keyboard.press('Escape')
    await app.page.getByRole('button', { name: 'Harbor.mp4', exact: true }).click()
    await expect(details.locator('video')).toHaveJSProperty('videoWidth', 128)
    await app.page.keyboard.press('Escape')
    await app.page.getByRole('button', { name: 'Voice.wav', exact: true }).click()
    await expect(details.locator('audio')).not.toHaveAttribute('controls', '')
    await expect(details.getByRole('slider')).toBeVisible()
    await app.page.keyboard.press('Escape')
    await app.openCanvas()
    const draft = app.page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await draft.fill('Keep my original draft')
    const ids: string[] = []
    for (const [name, tag] of [['Harbor.png', 'img'], ['Harbor.mp4', 'video'], ['Voice.wav', 'audio']] as const) {
      await openLibrary(app.page)
      await app.page.getByRole('button', { name, exact: true }).click()
      const src = await details.locator(tag).getAttribute('src')
      expect(src).toMatch(/^\/hua\/media\/[^/]+$/u)
      ids.push(src!.split('/').at(-1)!)
      await details.getByRole('button', { name: 'Reference in chat' }).click()
      await expect(draft).toContainText(name)
      await expect(draft).toContainText('Keep my original draft')
    }
    await app.page.getByRole('button', { name: 'Send message' }).click()
    await expect.poll(() => submitted.some(text => text.includes('Keep my original draft')
      && ids.every(id => text.includes('mediaId: ' + id)))).toBe(true)
  }, {
    mediaImport: true,
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      for (const block of blocks) if (block.text) submitted.push(block.text)
      return options.defaultReply
    }),
  })
})

test('批量添加后查看使用位置、引用到草稿，从库中删除仍保留画布原件', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    await app.openCanvas()
    const { page } = app
    const library = page.getByTestId('hua-library')
    const details = page.getByRole('dialog', { name: 'Asset details' })
    const original = () => library.getByRole('button', { name: 'River.png', exact: true }).click()
    const select = async () => {
      await library.getByRole('checkbox', { name: 'Select River.png' }).check()
      await library.getByRole('checkbox', { name: 'Select Forest.png' }).check()
    }
    const canvas = page.locator('[data-canvas-surface]')
    await openLibrary(app.page)
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: 'Upload' }).click()
    await (await chooser).setFiles([
      { name: 'River.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') },
      { name: 'Forest.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.shot1, 'base64') },
    ])
    await select()
    await library.getByRole('button', { name: 'Save as…' }).click()
    for (const [file, content] of [['river.png', MOCK_PNG_BASE64.scene], ['forest.png', MOCK_PNG_BASE64.shot1]] as const) {
      await expect.poll(() => readFile(join(app.home, file), 'base64').catch(() => '')).toBe(content)
    }
    await library.getByRole('button', { name: 'Add to current canvas' }).click()
    await expect(canvas).toContainText('River.png')
    await expect(canvas).toContainText('Forest.png')
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(canvas.locator('.react-flow__node-local_upload')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New node' })).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(canvas.locator('.react-flow__node-local_upload')).toHaveCount(2)
    await openLibrary(app.page)
    await original()
    await details.getByRole('button', { name: 'View on canvas' }).click()
    await expect(canvas).toBeVisible()
    const draft = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await draft.fill('Keep this line')
    await openLibrary(app.page)
    await original()
    await details.getByRole('button', { name: 'Reference in chat' }).click()
    await expect(draft).toContainText('Keep this line')
    await expect(draft).toContainText('River.png')
    await openLibrary(app.page)
    await select()
    await library.getByRole('button', { name: 'Delete' }).click()
    const confirmation = page.getByRole('dialog', { name: 'Delete 2 from assets?' })
    await expect(confirmation.getByText('Untitled canvas 1 · Default workspace', { exact: true })).toHaveCount(2)
    await confirmation.getByRole('button', { name: 'Cancel' }).click()
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await library.getByRole('button', { name: 'Delete' }).click()
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(library.getByTestId('hua-assets-empty')).toBeVisible()
    await app.restart()
    await app.reopenCanvas()
    await expect(app.page.locator('[data-canvas-surface]')).toContainText('River.png')
    await openLibrary(app.page)
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
  }, { mediaImport: true, downloadFiles: ['river.png', 'forest.png'] })
})

test('跨工作区引用须先明确添加到目标画布，拒绝时保留草稿', async () => {
  await withApp(async app => {
    const { page } = app
    const library = page.getByTestId('hua-library')
    const details = page.getByRole('dialog', { name: 'Asset details' })
    const select = () => library.getByRole('button', { name: 'Cloud.png', exact: true }).click()
    const reference = () => details.getByRole('button', { name: 'Reference in chat' }).click()
    await app.openCanvas()
    await openLibrary(app.page)
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: 'Upload' }).click()
    await (await chooser).setFiles({ name: 'Cloud.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') })
    await select()
    await details.getByRole('button', { name: 'Add to current canvas' }).click()
    await expect(page.locator('[data-canvas-surface]')).toContainText('Cloud.png')
    await mkdir(join(app.home, 'Snow'))
    await page.keyboard.press('ControlOrMeta+o')
    const picker = page.getByRole('dialog')
    await picker.getByText('Snow', { exact: true }).click()
    await picker.getByRole('button', { name: 'Open Snow' }).click()
    await expect(page.getByRole('button', { name: 'Choose workspace', exact: true })).toHaveText('Snow')
    await app.openCanvas()
    const draft = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await draft.fill('Keep this')
    await openLibrary(app.page)
    await select()
    await reference()
    await expect(details.getByRole('alert')).toContainText('Add this asset to the target canvas')
    await details.getByRole('button', { name: 'Add to current canvas' }).click()
    await expect(draft).toHaveText('Keep this')
    await openLibrary(app.page)
    await select()
    await reference()
    await expect(draft).toContainText('Cloud.png')
    await expect(draft).toContainText('Keep this')
  }, { mediaImport: true })
})
