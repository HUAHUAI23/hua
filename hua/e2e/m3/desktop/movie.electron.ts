/** 用七链验收导出的原件核对桌面画布的 MED 播放路径。 */
import { readFile } from 'node:fs/promises'
import { expect, test } from 'playwright/test'
import { withApp } from '../../fixtures.ts'

test('三镜成片导入画布后可播放并定位到每个镜头', async () => {
  const path = process.env.HUA_M3_MOVIE
  test.skip(!path, '需先运行七链主流程并指定 HUA_M3_MOVIE')
  const bytes = await readFile(path!, 'base64')
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.locator('.react-flow__pane').evaluate((element, data) => {
      const transfer = new DataTransfer()
      const buffer = Uint8Array.from(atob(data), char => char.charCodeAt(0))
      transfer.items.add(new File([buffer], '回家.mp4', { type: 'video/mp4' }))
      const bounds = element.getBoundingClientRect()
      element.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: transfer,
        clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2,
      }))
    }, bytes)
    const player = page.locator('.react-flow__node-local_upload video')
    await expect(player).toBeVisible()
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.duration)).toBe(12)
    for (const [channel, start] of [1, 5, 9].entries()) {
      await player.evaluate(async (v: HTMLVideoElement, time) => {
        v.muted = true
        v.currentTime = time
        await v.play()
      }, start)
      await expect.poll(() => player.evaluate((v: HTMLVideoElement) =>
        !v.seeking && v.videoWidth === 1920 && v.videoHeight === 1080 ? v.currentTime : 0,
      )).toBeGreaterThan(start + 0.1)
      const dominant = await player.evaluate((v: HTMLVideoElement) => {
        v.pause()
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(v, 0, 0, 1, 1)
        const rgb = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)
        return rgb.indexOf(Math.max(...rgb))
      })
      expect(dominant).toBe(channel)
    }
  }, { mediaImport: true })
})
