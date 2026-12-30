/** 画布分组：嵌套运行、接续、单节点运行和取消。 */
import { expect, test } from 'playwright/test'
import { captureThemes } from './helpers/creation.ts'
import { withApp } from './fixtures.ts'

test('嵌套组按连线接续运行，组内节点可只运行自己，取消后不再提交后续镜头', async () => {
  // 第 2 个任务停在生成中，便于观察整组进度；第 5 个任务用于取消。
  const held = new Map([['cgt-e2e-002', Promise.withResolvers<void>()], ['cgt-e2e-005', Promise.withResolvers<void>()]])
  await withApp(async ({ openCanvas, page, prepareVideoChain, providerReplay, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const { shot1VideoId, shot2VideoId, shot3VideoId } = await prepareVideoChain()
    const requests = () => providerReplay!.videoRequests.length
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const succeeded = (id: string) => node(id).locator('[data-run-status="succeeded"]').first()
    const groups = page.locator('.react-flow__node-node_group')
    const title = (id: string) => node(id).locator('[data-group-header] strong')
    const toolbar = (id: string) => page.locator(`[data-node-toolbar="${id}"]`)
    const pane = page.locator('.react-flow__pane')
    const fit = async () => {
      await page.getByRole('button', { name: '适应视图', exact: true }).click()
      await page.waitForTimeout(400)
    }
    const clear = async () => {
      await pane.click({ position: { x: 24, y: 80 } })
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    }
    const position = { x: 32, y: 24 }

    await expect(node(shot3VideoId)).toBeVisible()
    await fit()
    await node(shot2VideoId).click({ position })
    await node(shot3VideoId).click({ position, modifiers: ['Shift'] })
    const group = page.locator('[data-canvas-selection-bar] [data-action="group"]')
    await expect(group).toHaveAttribute('aria-label', '成组')
    await group.click()
    await expect(groups).toHaveCount(1)
    const inner = (await groups.getAttribute('data-id'))!

    // 组外的镜头一还没有结果，运行前说明缺哪个节点。
    await clear()
    await expect(node(inner).locator('[data-missing-inputs]')).toContainText('镜头一视频')
    await expect(node(inner).locator('[data-action="run-group"]')).toBeDisabled()
    await fit()
    await title(inner).click()
    await expect(toolbar(inner).locator('[data-missing-inputs]')).toContainText('请先完成组外节点：镜头一视频')
    await expect(toolbar(inner).getByRole('button', { name: '运行本组', exact: true })).toBeDisabled()
    await expect(toolbar(inner)).not.toContainText(/流程组|节点组|运行方式|按连线运行|单独运行/)
    await captureThemes(page, 'group-missing-input')

    await node(shot1VideoId).click({ position, modifiers: ['Shift'] })
    await group.click()
    await expect(groups).toHaveCount(2)
    const outer = (await page.locator(`.react-flow__node-node_group:not([data-id="${inner}"])`).getAttribute('data-id'))!
    await clear()
    await fit()
    expect(requests()).toBe(0)

    // 外层组包含子组成员，三个镜头依次接续。
    await title(outer).click()
    await toolbar(outer).getByRole('button', { name: '运行本组', exact: true }).click()
    await expect(succeeded(shot1VideoId)).toBeVisible()
    await expect.poll(requests).toBe(2)
    const progress = node(outer).locator('[data-group-run-status="running"]').first()
    await expect(progress).toContainText('1/3')
    await expect(title(inner)).toBeVisible()
    await captureThemes(page, 'group-nested-running')
    held.get('cgt-e2e-002')!.resolve()
    await expect(succeeded(shot3VideoId)).toBeVisible()
    expect(providerReplay!.videoRequests.map(request => JSON.stringify(request.body.content))).toEqual([
      expect.not.stringContaining('first_frame'), expect.stringContaining('first_frame'), expect.stringContaining('first_frame'),
    ])
    await expect(progress).toHaveCount(0)
    await clear()
    await captureThemes(page, 'group-nested-done')

    // 组内的单个节点只运行自己，下游镜头标记为待更新。
    await node(shot2VideoId).click({ position })
    await page.getByTestId('node-run-button').click()
    await expect.poll(requests).toBe(4)
    await expect(node(shot3VideoId).getByTestId('node-stale-badge')).toBeVisible()
    await expect(node(shot2VideoId).locator('[data-run-status="running"], [data-run-status="queued"]')).toHaveCount(0)
    expect(requests()).toBe(4)

    // 单独运行子组后取消：镜头三不会再提交，两个镜头已有的画面保留。
    await clear()
    await title(inner).click()
    await toolbar(inner).getByRole('button', { name: '运行本组', exact: true }).click()
    await expect.poll(requests).toBe(5)
    await node(inner).locator('[data-action="cancel-group-run"]').first().click()
    await expect(node(inner).locator('[data-group-status="cancelling"]')).toBeVisible()
    held.get('cgt-e2e-005')!.resolve()
    await expect(node(inner).locator('[data-group-status="cancelled"]')).toBeVisible()
    await expect(toolbar(inner).getByRole('button', { name: '运行本组', exact: true })).toBeEnabled()
    for (const id of [shot2VideoId, shot3VideoId]) await expect(node(id).locator('video, img').first()).toBeVisible()
    await clear()
    await captureThemes(page, 'group-cancelled')
    expect(requests()).toBe(5)
    expect(providerReplay!.videoRequests.some(request => request.duplicate)).toBe(false)
  }, {
    mediaImport: true,
    asyncProviders: { videoPollsBeforeSuccess: 1, beforeVideoPoll: async taskId => { await held.get(taskId)?.promise } },
    patch: '- id: locale\n  config:\n    preference: zh\n',
  })
})
