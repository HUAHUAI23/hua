/** 两端用不同横纵比的四张图和一个无图节点验证拼图。 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, type Page } from 'playwright/test'
import { captureThemes } from './creation.ts'

function scene(name: string, width: number, hue: number) {
  const root = process.env.HUA_FFMPEG_ROOT
  if (!root) throw new Error('Set HUA_FFMPEG_ROOT for image import')
  const buffer = execFileSync(join(root, 'bin/ffmpeg'), [
    '-v', 'error', '-f', 'lavfi', '-i', `mandelbrot=size=${width}x360:start_scale=${1.5 + hue / 180},hue=h=${hue}`,
    '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-',
  ], { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
  return { name, mimeType: 'image/png', buffer }
}

/** @param page - 已打开新画布的 1440 × 900 中文窗口。 */
export async function collageUploads(page: Page) {
  const add = page.getByRole('button', { name: '新建节点' })
  await add.click()
  await page.locator('[data-node-kind="text"]').click()
  await add.click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-node-kind="local_upload"]').click()
  await (await chooser).setFiles([
    scene('星潮.png', 640, 0), scene('落日.png', 480, 90),
    scene('极光.png', 640, 180), scene('晨雾.png', 480, 270),
  ])
  const uploads = page.locator('.react-flow__node-local_upload')
  await expect(uploads).toHaveCount(4)
  const fit = page.getByRole('button', { name: '适应视图', exact: true })
  await fit.click()
  await page.locator('.react-flow__pane').click({ position: { x: 24, y: 100 } })
  await page.keyboard.press('ControlOrMeta+a')
  const bar = page.locator('[data-canvas-selection-bar]')
  await expect(bar).toHaveAttribute('data-selected-count', '5')
  await captureThemes(page, 'selection')
  await expect(bar).toContainText('已跳过 1 个无图节点')
  await bar.getByRole('button', { name: '拼图', exact: true }).click()
  const editor = page.getByTestId('canvas-collage')
  const dimensions = editor.getByTestId('collage-size')
  await editor.getByRole('button', { name: '横排' }).click()
  await expect(dimensions).toHaveText('2288 × 360 px')
  await editor.getByRole('button', { name: '竖排' }).click()
  await expect(dimensions).toHaveText('640 × 1488 px')
  await page.keyboard.press('Escape')
  await editor.getByRole('button', { name: '继续编辑' }).click()
  await editor.getByRole('button', { name: '网格' }).click()
  const items = editor.locator('[data-collage-item]')
  await expect(items.filter({ hasText: '星潮' })).toHaveAttribute('title', '星潮')
  const title = await items.first().getAttribute('title')
  if (!title) throw new Error('Missing first image')
  await items.first().dragTo(items.nth(1))
  await expect(items.nth(1)).toHaveAttribute('title', title)
  await items.nth(1).press('ArrowUp')
  await expect(items.first()).toHaveAttribute('title', title)
  await editor.getByRole('spinbutton').fill('24')
  await editor.getByText('在图片下方显示名称').click()
  const preview = editor.locator('svg[role="img"]')
  await expect(preview.locator('text')).toHaveCount(4)
  await expect(preview.locator('text').filter({ hasText: '星潮' })).toHaveText('星潮')
  await expect(preview.locator(':scope > rect')).toHaveAttribute('fill', /^url\(#/u)
  await captureThemes(page, 'collage-transparent')
  await editor.getByText('透明背景').click()
  await expect(preview.locator(':scope > rect')).toHaveAttribute('fill', '#ffffff')
  await expect(dimensions).toHaveText(/ × 824 px$/u)
  await expect(preview.locator('image')).toHaveCount(4)
  await captureThemes(page, 'collage', async () => {
    const surround = editor.locator('div:has(> svg[role="img"])')
    await expect(surround).not.toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(surround).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  })
  await editor.getByRole('button', { name: '创建拼图' }).click()
  await expect(editor).toBeHidden()
  await expect(uploads).toHaveCount(5)
  await expect(uploads.filter({ hasText: '824' })).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(uploads).toHaveCount(4)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(uploads).toHaveCount(5)
  await fit.click()
  await page.locator('.react-flow__pane').click({ position: { x: 24, y: 100 } })
  const source = uploads.filter({ hasText: '星潮.png' })
  await source.hover()
  const replace = page.waitForEvent('filechooser')
  await page.locator('[data-node-toolbar]').getByRole('button', { name: '替换素材' }).click()
  await (await replace).setFiles(scene('新星潮.png', 640, 45))
  await expect(source).toContainText('新星潮.png')
  const collages = uploads.filter({ hasText: '拼图' })
  const original = await collages.getAttribute('data-id')
  if (!original) throw new Error('Missing original collage')
  await collages.click()
  await bar.getByRole('button', { name: '来源图已更新，重新拼图' }).click()
  await expect(editor.getByRole('spinbutton')).toHaveValue('24')
  await expect(items.filter({ hasText: '新星潮' })).toHaveAttribute('title', '新星潮')
  await expect(preview.locator('text').filter({ hasText: '新星潮' })).toHaveText('新星潮')
  await editor.getByRole('button', { name: '创建拼图' }).click()
  await expect(editor).toBeHidden()
  await expect(collages).toHaveCount(2)
  await fit.click()
  await expect.poll(() => collages.evaluateAll(nodes => {
    const [a, b] = nodes.map(node => node.getBoundingClientRect())
    return a && b && a.width > 0 && b.width > 0 &&
      (a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
  })).toBe(true)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(collages).toHaveCount(1)
  await expect(collages).toHaveAttribute('data-id', original)
  await expect(source).toContainText('新星潮.png')
}
