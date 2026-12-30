/** 画布连线与上传节点的共用操作。 */
import { expect, type Locator } from 'playwright/test'

/**
 * 选中上传节点，使指针离开卡片后仍能操作该节点的工具条。
 * @param node - 已有素材的上传节点。
 * @returns 与选中节点对应的工具条。
 */
export async function selectUploadToolbar(node: Locator): Promise<Locator> {
  const id = await node.getAttribute('data-id')
  if (!id) throw new Error('Missing upload node ID')
  await node.locator('footer').click()
  await expect(node).toHaveClass(/\bselected\b/)
  return node.page().locator(`[data-node-toolbar="${id}"]`)
}

/**
 * 通过上传节点工具条打开文件选择器并替换素材。
 * @param node - 要保留连线和版本的上传节点。
 * @param file - 本次替换的媒体文件。
 */
export async function replaceUpload(node: Locator, file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  const toolbar = await selectUploadToolbar(node)
  const replace = toolbar.getByRole('button', { name: /^(Replace media|替换素材)$/ })
  await expect(replace).toBeEnabled()
  const [picker] = await Promise.all([node.page().waitForEvent('filechooser'), replace.click()])
  await picker.setFiles(file)
}

/**
 * 锚点只有一个画布像素，缩小后需按视口比例定位旁边的加号。
 * @param handle - 节点的连线锚点。
 * @param offset - 相对锚点中心的水平距离，单位为画布像素。
 */
export async function moveToHandle(handle: Locator, offset: number): Promise<void> {
  const point = await handle.evaluate((element, distance) => {
    const viewport = element.closest('.react-flow__viewport')
    if (!viewport) throw new Error('Missing canvas viewport')
    const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a
    const box = element.getBoundingClientRect()
    return { x: box.x + box.width / 2 + distance * zoom, y: box.y + box.height / 2 }
  }, offset)
  await handle.page().mouse.move(point.x, point.y, { steps: 6 })
}

/**
 * 在输出加号上按下鼠标，由调用方拖到目标并松开。
 * @param output - 源节点的输出锚点。
 */
export async function beginConnection(output: Locator): Promise<void> {
  await moveToHandle(output, 18)
  await output.page().mouse.down()
}
