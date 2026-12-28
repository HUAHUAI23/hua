/** 真实浏览器、正式密码登录和 Host。模型沿用桌面端的本机回放。 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test, type Page } from 'playwright/test'
import { configureByok, mediaImportEnv } from '../fixtures.ts'
import { MOCK_PNG_BASE64 } from '../fixtures/three-shot-media.ts'
import { captureThemes, dropVideo, useChinese } from '../helpers/creation.ts'
import { editDocument } from '../helpers/documents.ts'
import { generateImage } from '../helpers/product-ui.ts'

async function withWeb(page: Page, run: (requests: unknown[]) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'hua-e2e-web-'))
  try {
    const providers = await configureByok(home)
    try {
      const host = spawn(process.execPath, [
        '--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--profile', 'hua-web',
        '--patch', providers.env.HUA_DESKTOP_MODEL_PATCH, '--no-open', '--port', '0',
      ], {
        cwd: resolve(import.meta.dirname, '../../..'),
        env: { ...process.env, ...providers.env, ...mediaImportEnv(), HOME: home,
          HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_CLOUD_ENVIRONMENT: 'none' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const closed = once(host, 'close')
      const startup = setTimeout(() => host.kill('SIGKILL'), 60_000)
      let startupError = ''
      host.stderr.setEncoding('utf8').on('data', (chunk: string) => { startupError = (startupError + chunk).slice(-3000) })
      const output = createInterface({ input: host.stdout })
      try {
        for await (const line of output) {
          if (!line.startsWith('Hua: ')) continue
          clearTimeout(startup)
          const origin = new URL(line.slice(5)).origin
          await page.goto(origin)
          const password = randomBytes(18).toString('hex')
          await page.getByLabel('新密码', { exact: true }).fill(password)
          await page.getByLabel('再次输入新密码').fill(password)
          await page.getByRole('button', { name: '设置密码并进入' }).click()
          await expect(page).toHaveURL(origin + '/')
          await run(providers.requests)
          return
        }
        throw new Error('浏览器版在公布访问地址前退出\n' + startupError.replaceAll(providers.env.HUA_MOCK_API_KEY, '[redacted]'))
      } finally {
        clearTimeout(startup)
        host.kill()
        const force = setTimeout(() => host.kill('SIGKILL'), 5000)
        try { await closed } finally { clearTimeout(force) }
      }
    } finally { await providers.close() }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }) }
}

test('个人浏览器版支持文字创作、原件下载、画布编辑、生成和成片', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    const nav = page.getByRole('navigation', { name: '全局面板' })
    const panel = (name: string) => nav.getByRole('button', { name, exact: true })
    await expect(panel('画布')).toBeVisible()
    await panel('文字创作').click()
    await page.getByTestId('writing-documents').click()
    await page.getByRole('button', { name: '新建文档' }).click()
    const form = page.getByTestId('create-document-modal')
    await form.getByLabel('标题', { exact: true }).fill('灯塔来信')
    await form.getByLabel('文档类型').click()
    await page.getByRole('menuitem', { name: '文本', exact: true }).click()
    await form.getByLabel('初始正文').fill('天色将明，码头上的渔船陆续离港。')
    await form.getByRole('button', { name: '创建', exact: true }).click()
    await editDocument(page, { text: '远处的灯塔又闪了一下。', save: false })
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+Alt+s')
    await expect(page.getByTestId('document-save-status')).toHaveText('已保存')
    await captureThemes(page, 'writing')
    await panel('资产').click()
    const library = page.getByTestId('hua-library')
    const file = { name: '海港.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') }
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: '上传', exact: true }).click()
    await (await chooser).setFiles(file)
    await expect(library.getByRole('listitem')).toHaveCount(1)
    await library.evaluate((element, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '海港.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    }, MOCK_PNG_BASE64.shot1)
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await library.getByRole('button', { name: file.name, exact: true }).last().click()
    const details = page.getByRole('dialog')
    await expect(details.getByRole('button', { name: '另存为…' })).toHaveCount(0)
    const download = page.waitForEvent('download')
    await details.getByRole('button', { name: '下载', exact: true }).click()
    expect(await readFile(await (await download).path())).toEqual(file.buffer)
    await page.keyboard.press('Escape')
    await panel('画布').click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
    const pane = page.locator('.react-flow__pane')
    await page.getByRole('button', { name: '快捷键说明' }).click()
    const guide = page.getByRole('dialog', { name: '快捷键与画布操作' })
    await expect(guide.getByText('创建副本').locator('..').locator('kbd')).toHaveText(['⇧', 'D'])
    await expect(guide.getByText('放大', { exact: true }).locator('..').locator('kbd')).toHaveText(['+'])
    await captureThemes(page, 'shortcuts')
    await page.keyboard.press('Escape')
    await pane.click()
    await page.keyboard.press('=')
    await expect(page.getByRole('button', { name: '缩放百分比' })).toHaveText('120%')
    await page.keyboard.press('-')
    await expect(page.getByRole('button', { name: '缩放百分比' })).toHaveText('100%')
    await pane.evaluate((element, bytes) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '灯塔.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    }, MOCK_PNG_BASE64.character)
    const images = page.locator('.react-flow__node-local_upload')
    await images.locator('footer').click()
    await page.keyboard.press('ControlOrMeta+d')
    await expect(images).toHaveCount(1)
    await page.keyboard.press('Shift+d')
    await expect(images).toHaveCount(2)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(images).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(images).toHaveCount(0)
    const node = await generateImage(page, '画一只猫')
    await expect(page.locator('[data-node-toolbar] a[download]')).toBeVisible()
    await expect.poll(() => node.getByRole('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(page.locator('[data-hua-tasks-toast][data-notice-status="succeeded"]')).toBeVisible()
    expect(requests).toHaveLength(1)
    await captureThemes(page, 'generation')
    await page.keyboard.press('Escape')
    await dropVideo(page, 1)
    await dropVideo(page, 2)
    await page.getByTestId('canvas-compose').click()
    const dialog = page.getByTestId('canvas-compose-dialog')
    const clips = dialog.getByRole('checkbox')
    await clips.first().check()
    await clips.last().check()
    await dialog.getByRole('button', { name: '添加片段 (2)' }).click()
    await dialog.getByRole('button', { name: '合成', exact: true }).click()
    const movie = dialog.getByRole('link', { name: '下载成片' })
    await expect(movie).toBeVisible({ timeout: 60_000 })
    const player = dialog.getByLabel('最近成片')
    await expect(player).toHaveJSProperty('videoWidth', 1920)
    await expect(movie).toHaveAttribute('href', await player.getAttribute('src') ?? '')
    await captureThemes(page, 'movie')
    const result = page.waitForEvent('download')
    await movie.click()
    const video = await result
    expect(video.suggestedFilename()).toBe('video.mp4')
    expect((await readFile(await video.path())).toString('ascii', 4, 8)).toBe('ftyp')
    expect(requests).toHaveLength(1)
  })
})
