/** 工作区文件在侧栏直接打开，不经过素材库导入。 */
import { execFileSync } from 'node:child_process'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { SAMPLE_SHOT_MP4_PATH, SAMPLE_SHOT_METADATA } from './fixtures/three-shot-media.ts'
import { withApp } from './fixtures.ts'
import { openFirstSession } from './helpers/creation.ts'
import { seekToMiddle } from './helpers/media.ts'

test('在工作区侧栏拖动视频和音频进度，再从中间继续播放', async () => {
  await withApp(async ({ home, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openFirstSession(page)
    const root = join(home, 'Documents', 'deepseek-harness', 'default-workspace')
    await copyFile(SAMPLE_SHOT_MP4_PATH, join(root, '雨夜长街.mp4'))
    const ffmpeg = process.env.HUA_FFMPEG_ROOT!
    execFileSync(join(ffmpeg, 'bin/ffmpeg'), [
      '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', join(root, '雨声.wav'),
    ], { env: { ...process.env, LD_LIBRARY_PATH: join(ffmpeg, 'lib') } })
    const column = page.locator('[data-rightbar-col]')
    await page.locator('[data-sidebar-right-expand]').click()
    await column.locator('[data-sidebar-right-guide-entry="files"]').click()
    const open = async (name: string, kind: string, duration: number) => {
      await column.locator('[data-files-entry="file"]:visible').getByRole('button', { name }).click()
      const player = column.locator('[data-textpreview-state="media"] ' + kind)
      const report = await seekToMiddle(player)
      expect(report).toMatchObject({ duration, seekableEnd: duration, position: duration / 2 })
      expect(report.resumedAt).toBeGreaterThan(report.position)
    }
    await open('雨夜长街.mp4', 'video', SAMPLE_SHOT_METADATA.durationSeconds)
    await column.getByRole('tab', { name: /Files|文件/ }).click()
    await open('雨声.wav', 'audio', 5)
  })
})
