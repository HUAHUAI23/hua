/** Covers, tail frames and seeking of stored videos through the media addresses the canvas uses. */
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { SAMPLE_SHOT_METADATA } from './fixtures/three-shot-media.ts'
import { expectDecoded, seekToMiddle } from './helpers/index.ts'

test('视频节点与版本条显示封面，续接节点显示尾帧，播放器可拖到中间继续播放', async () => {
  await withApp(async ({ openCanvas, page, listNodeVersions, prepareVideoChain, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const { shot1VideoId, shot2VideoId } = await prepareVideoChain()
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const shot = node(shot1VideoId)
    await expect(shot).toBeVisible()
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await shot.click({ position: { x: 32, y: 24 } })
    await page.getByTestId('node-run-button').click()

    const viewer = page.getByRole('dialog')
    const versions = listNodeVersions(shot)
    await expect(versions).toHaveCount(2)
    await expect(versions.first()).toHaveAttribute('aria-pressed', 'true')
    await page.locator('[data-node-toolbar]').getByRole('button', { name: /fullscreen|全屏查看/i }).click()
    await expect(viewer.locator('video')).toBeVisible()
    await expect(viewer.getByTestId('hua-media-counter')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()

    await expectDecoded(shot.getByRole('img', { name: '镜头一视频' }), 'poster', SAMPLE_SHOT_METADATA.width)
    await expect(shot.getByTestId('video-poster-placeholder')).toHaveCount(0)
    const continuation = node(shot2VideoId).getByTestId('video-continuation-preview')
    await expectDecoded(continuation.locator('img'), 'tail_frame', SAMPLE_SHOT_METADATA.width)
    await expect(continuation).toHaveAttribute('data-continuation-state', 'ready')
    // The provider returned the clip and a 1x1 last-frame image, so the strip below the node shows one of each.
    const outputs = versions.locator('img')
    await expectDecoded(outputs.nth(0), 'thumb', SAMPLE_SHOT_METADATA.width)
    await expectDecoded(outputs.nth(1), 'thumb', 1)
    await page.screenshot({ path: test.info().outputPath('cover-and-tail-frame.png') })

    await shot.getByRole('button', { name: '镜头一视频' }).click()
    const report = await seekToMiddle(viewer.locator('video'))
    expect(report).toMatchObject({ duration: SAMPLE_SHOT_METADATA.durationSeconds, seekableEnd: SAMPLE_SHOT_METADATA.durationSeconds, position: 1 })
    expect(report.resumedAt).toBeGreaterThan(1.1)
    await page.screenshot({ path: test.info().outputPath('player-middle.png') })
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()

    await page.screenshot({ path: test.info().outputPath('version-cover.png') })
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 0, largeVideo: true } })
})
