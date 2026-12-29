/** 画布连线用例共用的鼠标操作。 */
import type { Locator } from 'playwright/test'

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
