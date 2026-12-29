/** 两端使用同一张图片验证标注、草稿交接和可重编辑性。 */
import { expect, type Page } from 'playwright/test'
import { captureThemes } from './creation.ts'
import { cropFixture } from './image-crop.ts'

/** @param page - 已打开中文画布的应用窗口。 */
export async function reopenAnnotation(page: Page) {
  await page.locator('.react-flow__node-local_upload').hover()
  await page.locator('[data-node-toolbar]').getByRole('button', { name: '标注', exact: true }).click()
  const dialog = page.getByTestId('canvas-annotation-dialog')
  await expect(dialog.locator('[data-mark]')).toHaveCount(5)
  await expect(dialog.locator('text')).toHaveText('这里换成浅蓝色')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
}

/**
 * @param page - 1440 × 900 中文空画布。
 * @param existingDraft - 在已有草稿中交接，或检验空草稿。
 */
export async function annotateUpload(page: Page, existingDraft = true) {
  const composer = page.locator('[data-composer-input][contenteditable=true]:visible').last()
  if (existingDraft) await composer.fill('保留原来的构图')
  await page.getByRole('button', { name: '新建节点' }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-node-kind="local_upload"]').click()
  await (await chooser).setFiles({ name: '分形光影.png', mimeType: 'image/png', buffer: cropFixture() })
  const node = page.locator('.react-flow__node-local_upload')
  await node.hover()
  const image = node.locator('article img')
  await expect(image).toBeVisible()
  const original = await image.getAttribute('src')
  const toolbar = page.locator('[data-node-toolbar]')
  await expect(toolbar.getByRole('button', { name: '标注', exact: true })).toBeEnabled()
  await toolbar.getByRole('button', { name: '全屏查看' }).click()
  await page.getByTestId('hua-media-annotate').click()
  const dialog = page.getByTestId('canvas-annotation-dialog')
  await expect(page.getByRole('dialog', { name: '标注' })).toHaveCSS('width', '960px')
  const canvas = dialog.getByLabel('图片标注区')
  await expect(canvas).toBeVisible()
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Missing annotation canvas')
  const draw = async (tool: string, x: number, y: number, u: number, v: number) => {
    await button(tool).click()
    await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * u, bounds.y + bounds.height * v, { steps: 6 })
    await page.mouse.up()
  }
  await draw('圆圈', 0.27, 0.27, 0.46, 0.58)
  await page.keyboard.press('Escape')
  await button('继续编辑').click()
  const content = dialog.getByLabel('输入标注文字')
  for (const blank of ['', '   ', '清空已有文字']) {
    await button('文字').click()
    await canvas.click({ position: { x: bounds.width * 0.5, y: bounds.height * 0.5 } })
    await expect(content).toBeFocused()
    if (blank) await content.fill(blank)
    if (blank.trim()) await content.clear()
    await draw('方框', 0.1, 0.1, 0.3, 0.3)
    await expect(dialog.locator('[data-mark]')).toHaveCount(2)
    await expect(dialog.locator('text')).toHaveCount(0)
    await expect(button('保存为新版本')).toBeEnabled()
    await button('撤销').click()
    if (blank.trim()) {
      await button('撤销').click()
      await expect(dialog.locator('text')).toHaveText(blank)
      await button('撤销').click()
    }
    await expect(dialog.locator('[data-mark]')).toHaveCount(1)
  }
  await draw('箭头', 0.64, 0.19, 0.46, 0.35)
  await button('黄色').click()
  await draw('方框', 0.7, 0.55, 0.87, 0.76)
  await draw('画笔', 0.14, 0.8, 0.32, 0.72)
  await button('撤销').click()
  await expect(dialog.locator('[data-mark]')).toHaveCount(3)
  await button('重做').click()
  await button('白色').click()
  await button('文字').click()
  await canvas.click({ position: { x: bounds.width * 0.59, y: bounds.height * 0.09 } })
  await dialog.getByLabel('输入标注文字').fill('这里换成浅蓝色')
  await button('选择').click()
  await canvas.press('Enter')
  await canvas.press('ArrowRight')
  await button('粗').click()
  await button('删除').click()
  await button('撤销').click()
  await dialog.getByLabel('交给助手修改').check()
  await captureThemes(page, 'annotation')
  await button('保存为新版本').click()
  await expect(dialog).toBeHidden()
  await expect(node).toHaveCount(1)
  await expect(image).not.toHaveAttribute('src', original!)
  await expect(page.getByText(/当前助手模型不支持看图/)).toBeVisible()
  if (existingDraft) await expect(composer).toContainText('保留原来的构图')
  await expect(composer).toContainText('请按图上的标注修改')
  await expect(composer).toContainText('这里换成浅蓝色')
  await expect(composer).toContainText('原图')
  await expect(composer).toContainText('标注图')
  await node.click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(image).toHaveAttribute('src', original!)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(image).not.toHaveAttribute('src', original!)
  await reopenAnnotation(page)
}

/** @param page - 显示已标注上传节点的浏览器画布。 */
export async function checkAnnotationWarning(page: Page) {
  const node = page.locator('.react-flow__node-local_upload')
  await node.click()
  const prompt = page.waitForEvent('dialog').then(async confirmation => {
    await confirmation.dismiss()
    expect(confirmation.message()).toContain('带有标注')
  })
  await Promise.all([prompt, node.getByTestId('version-select-upload:1').click()])
}
