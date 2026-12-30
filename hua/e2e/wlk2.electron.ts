import { execFileSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test('竖图、30 秒视频和波形卡片并排展示，切换主题保留进度', async () => {
  await withApp(async ({ openCanvas, page, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const ffmpeg = join(process.env.HUA_FFMPEG_ROOT || '/usr', 'bin', 'ffmpeg')
    const image = join(import.meta.dirname, 'ext-4/river-mountain.png')
    const portrait = join(home, '雪山.png')
    const video = join(home, '山间云海.webm')
    const audio = join(home, '山谷回声.wav')
    execFileSync(ffmpeg, ['-v', 'error', '-i', image, '-vf', 'crop=315:560', portrait])
    execFileSync(ffmpeg, ['-v', 'error', '-i', image, '-vf',
      'zoompan=z=1+on/1600:d=360:s=640x360:fps=12', '-pix_fmt', 'yuv420p', '-c:v', 'libvpx', '-deadline', 'realtime', '-threads', '2', video])
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:duration=30:seed=3:sample_rate=8000',
      '-af', 'tremolo=f=0.23:d=0.85', audio])
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const bounds = await pane.boundingBox()
    if (!bounds) throw new Error('Canvas unavailable')
    for (const [path, type, x, y] of [
      [portrait, 'image/png', 0.27, 0.47],
      [video, 'video/webm', 0.7, 0.31],
      [audio, 'audio/wav', 0.7, 0.61],
    ] as const) {
      const name = basename(path)
      await pane.evaluate((element, data) => {
        const transfer = new DataTransfer()
        const bytes = Uint8Array.from(atob(data.bytes), char => char.charCodeAt(0))
        transfer.items.add(new File([bytes], data.name, { type: data.type }))
        element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer,
          clientX: data.clientX, clientY: data.clientY }))
      }, { bytes: (await readFile(path)).toString('base64'), type, name,
        clientX: Math.round(bounds.x + bounds.width * x), clientY: Math.round(bounds.y + bounds.height * y) })
      await expect(page.locator('.react-flow__node-local_upload').filter({ hasText: name })).toBeVisible()
    }
    const track = page.locator('[data-audio-player]')
    await expect(track.locator('i')).toHaveCount(96)
    await expect(track.locator('button [data-icon*="triangle-right-fill"]')).toBeVisible()
    await expect(page.locator('.react-flow__node-local_upload').filter({ has: page.locator('video') })
      .locator('button [data-icon*="triangle-right-fill"]')).toBeVisible()
    await expect(page.locator('.react-flow__node video')).toHaveJSProperty('duration', 30)
    await track.getByRole('slider').click()
    await expect(track).toContainText('0:30')
    await expect(track.locator('[data-played=true]').first()).toBeVisible()
    await pane.click({ position: { x: 12, y: 12 } })
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expect.poll(() => page.locator('.react-flow__node-local_upload').evaluateAll(nodes => {
      const surface = document.querySelector('[data-canvas-surface]')!.getBoundingClientRect()
      return nodes.length === 3 && nodes.every(node => {
        const rect = node.getBoundingClientRect()
        return rect.x >= surface.x && rect.right <= surface.right && rect.y >= surface.y && rect.bottom <= surface.bottom
      })
    })).toBe(true)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('body')).toHaveCSS('background-color',
        colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`canvas-${colorScheme}.png`) })
    }

    const node = page.locator('.react-flow__node-local_upload').filter({ has: track })
    await node.click({ position: { x: 8, y: 8 } })
    await node.locator('[data-audio-player] button').click()
    await expect(node.locator('audio')).toHaveJSProperty('paused', false)
    await page.locator('[data-node-toolbar]').getByRole('button', { name: /fullscreen|全屏查看/i }).click()
    await expect(page.locator('dialog audio')).toHaveJSProperty('paused', false)
    await expect(node.locator('audio')).toHaveJSProperty('paused', true)
  }, { mediaImport: true })
})
