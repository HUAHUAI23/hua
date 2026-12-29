/** 统计真实输入期间视口位置发生变化的帧。 */
import { expect, type Page } from 'playwright/test'

/**
 * @param page - 当前活动窗口。
 * @param kind - 大画布平移或资产列表滚动。
 * @returns 从首次输入到最后一次绘制机会的帧率及原始计数。
 */
export async function motion(page: Page, kind: 'canvas' | 'assets') {
  const drag = kind === 'canvas'
  const area = drag ? page.locator('.react-flow__pane') : page.getByTestId('hua-assets-list').locator('..')
  const box = await area.boundingBox()
  if (!box) throw new Error(`${kind} 不可见`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  if (drag) await page.mouse.down({ button: 'middle' })

  const target = drag ? page.locator('.react-flow__viewport') : area
  const meter = await target.evaluateHandle((element, pan) => {
    const position = () => pan ? element.style.transform : element.scrollTop
    let last = position()
    let frames = 0
    let ticks = 0
    const start = performance.now()
    function sample() {
      ticks++
      const current = position()
      if (current !== last) frames++
      last = current
      frame = requestAnimationFrame(sample)
    }
    let frame = requestAnimationFrame(sample)
    return () => {
      cancelAnimationFrame(frame)
      const ms = performance.now() - start
      return { frames, ticks, ms, fps: frames * 1000 / ms }
    }
  }, drag)
  try {
    const start = performance.now()
    for (let elapsed = 0; elapsed < 4000; elapsed = performance.now() - start) {
      if (drag) {
        const phase = elapsed * Math.PI / 1000
        await page.mouse.move(x + Math.sin(phase) * 160, y + Math.sin(phase * 2) * 60)
      } else {
        await page.mouse.wheel(0, Math.floor(elapsed / 800) % 2 === 0 ? 14 : -14)
      }
    }
    if (drag) await page.mouse.up({ button: 'middle' })
    const sample = await meter.evaluate(stop => new Promise<ReturnType<typeof stop>>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(stop())))
    }))
    expect(sample.frames).toBeGreaterThan(0)
    return sample
  } finally {
    await meter.dispose()
  }
}
