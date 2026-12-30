import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Locator, type Page } from 'playwright/test'
import { expectDecoded } from '../helpers/media.ts'
import { assertShotContinuity, expectedVersionReply } from '../helpers/three-shot.ts'
import { withApp } from '../fixtures.ts'
import {
  THREE_SHOT_PROMPTS,
  createThreeShotLlmServer,
} from '../fixtures/index.ts'
import { SAMPLE_SHOT_METADATA } from '../fixtures/three-shot-media.ts'

test.describe('「三镜头短片」M2 主流程端到端自动化（不登录、纯 BYOK）', () => {
  test('完整闭环：文案→资产抽取→审批拒绝与同意→分镜编辑→三镜头首帧→三段视频尾帧接续→重启恢复→版本替换感知', async () => {
    test.setTimeout(240_000)

    let shot3Polling = false
    const shot3Gate = Promise.withResolvers<void>()
    let shot3GateArmed = false

    await withApp(async app => {
      const { home, providerReplay } = app
      expect(providerReplay).toBeDefined()

      try {
        // ── 步骤 1：冷启动与 BYOK 配置（不登录、不读写 ~/.dsh、无第三方品牌） ──
        const profilePatch = await readFile(join(home, 'providers.yml'), 'utf8')
        expect(profilePatch).toContain('hua-mock')
        expect(profilePatch).toContain('hua-async-provider-replay')
        expect(existsSync(join(home, '.dsh'))).toBe(false)

        const initialBodyText = await app.page.locator('body').innerText()
        expect(initialBodyText).not.toMatch(/deepseek/i)

        // ── 步骤 2：新建画布并发送 200 字初始文案 ──
        await app.openCanvas()

        const workspace = app.page.locator('main[data-mode]')
        await expect(workspace).toHaveAttribute('data-mode', 'docked')
        await expect(workspace).toHaveAttribute('data-collapsed', 'false')

        const surface = app.page.locator('[data-canvas-surface="true"]')
        const conversation = workspace.locator('> aside')
        await expect(surface).toBeVisible()
        await expect(conversation).toBeVisible()

        await app.chat(THREE_SHOT_PROMPTS.extractAssets)

        // Agent 抽取角色/场景资产并添加 2 个资产生图节点，随后触发首次生图审批
        const charAssetNode = await app.waitForNode('角色资产：林岚')
        const sceneAssetNode = await app.waitForNode('场景资产：雨夜老港口')
        await expect(charAssetNode.locator('[data-author="agent"]')).toBeVisible()
        await expect(sceneAssetNode.locator('[data-author="agent"]')).toBeVisible()

        // ── 步骤 3：花钱前审批（拒绝与同意双路径）与资产板核验 ──
        await app.waitForApprovalPrompt()

        // 断言：未审批前无任何生成任务创建
        expect(countGenTasks(home)).toBe(0)
        expect(providerReplay!.imageRequests).toHaveLength(0)

        // 拒绝路径：点击拒绝后仍无生成任务创建，Agent 确认已取消
        await app.rejectSpend()
        await expect(app.page.getByText(/已收到拒绝审批，未提交角色资产图生成任务/)).toBeVisible()
        expect(countGenTasks(home)).toBe(0)
        expect(providerReplay!.imageRequests).toHaveLength(0)
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step3-rejected.png') })

        // 同意路径：用户确认后依次同意角色与场景资产图审批
        await sendFollowUp(app.page, THREE_SHOT_PROMPTS.confirmAssetImages)
        await app.approveSpend()
        await expectImageNodeCompleted(charAssetNode)
        await app.approveSpend()
        await expectImageNodeCompleted(sceneAssetNode)

        await expect(app.page.getByText(/资产参考图均已生成并绑定完成/)).toBeVisible()
        expect(countSucceededTasks(home)).toBe(2)

        // 打开故事资产板核验角色与场景资产及主参考图缩略图
        const assetsBoard = await app.openAssetsBoard()
        const linLanItem = await app.expectAssetVisible('林岚')
        const harborItem = await app.expectAssetVisible('雨夜老港口')
        await expectAssetDetailHasLoadedImage(assetsBoard, linLanItem)
        await assetsBoard.getByRole('button', { name: /^(Back to list|返回列表)$/ }).click()
        await expectAssetDetailHasLoadedImage(assetsBoard, harborItem)
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step3-assets.png') })

        // ── 步骤 4：Agent 撰写分镜文档 + Plate 编辑器人工修改保存 ──
        await assetsBoard.getByRole('button', { name: /^(Close drawer|关闭抽屉)$/ }).click()
        await sendFollowUp(app.page, THREE_SHOT_PROMPTS.writeStoryboard)
        await expect(app.page.getByText(/已创建分镜文档「雨夜老港口三镜头分镜」/)).toBeVisible()

        await expect(app.page.getByRole('button', { name: /^(Stop generating|停止生成)$/ })).toHaveCount(0)
        await app.page.getByRole('button', { name: /^(Completed in|已完成)/ }).last().click()
        await app.page.getByRole('button', { name: /^(Called tools|已调用工具)$/ }).last().click()
        const result = app.page.locator('[data-card-kind="document-changed"]').filter({ hasText: '雨夜老港口三镜头分镜' })
        await result.getByRole('button', { name: /^(Open in editor|在编辑器打开)$/ }).click()
        await expect(app.page.getByTestId('document-plate-editor')).toBeVisible()
        await expect(app.page.getByTestId('document-version-badge')).toContainText(/v1/i)

        const manualEditText = '镜头二补充：船灯在雾中闪烁亮起。'
        await app.editDocument({ text: manualEditText, mode: 'append', save: true })
        await expect(app.page.getByTestId('document-version-badge')).toContainText(/v2/i)
        await expect(app.page.getByTestId('document-conflict-dialog')).toHaveCount(0)
        expect(readLatestDocumentVersion(home)).toMatchObject({
          version: 2,
          containsEdit: true,
        })
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step4-document.png') })
        await app.openDocumentsPanel()
        const scope = app.page.getByRole('combobox', { name: /^(Workspace|文档范围)$/ })
        const defaultOption = scope.getByRole('option', { name: /^(Default workspace|默认工作区)$/ })
        await scope.selectOption({ label: await defaultOption.innerText() })
        const reopened = await app.selectDocument(/雨夜老港口三镜头分镜/)
        await expect(reopened).toContainText(manualEditText)
        await expect(app.page.getByTestId('document-version-badge')).toContainText(/v2/i)

        // ── 步骤 5：生成三个镜头的首帧图片 ──
        await returnToCanvas(app.page)
        await sendFollowUp(app.page, THREE_SHOT_PROMPTS.generateShotImages)

        const shot1ImageNode = await app.waitForNode('镜头一首帧')
        const shot2ImageNode = await app.waitForNode('镜头二首帧')
        const shot3ImageNode = await app.waitForNode('镜头三首帧')

        await app.approveSpend()
        await expectImageNodeCompleted(shot1ImageNode)
        await app.approveSpend()
        await expectImageNodeCompleted(shot2ImageNode)
        await app.approveSpend()
        await expectImageNodeCompleted(shot3ImageNode)

        await expect(app.page.getByText(/三个镜头的首帧图片已全部生成并回写到画布节点/)).toBeVisible()
        expect(countSucceededTasks(home)).toBe(5)
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step5-shot-images.png') })

        // ── 步骤 6：生成三段视频，第 2、3 镜接续上一镜尾帧 + 媒体播放器验证 ──
        const canvasId = readLatestCanvasId(home)
        const shot1ImageNodeId = await shot1ImageNode.getAttribute('data-id')
        expect(shot1ImageNodeId).toBeTruthy()

        const videoChain = await app.prepareVideoChain(canvasId, shot1ImageNodeId!)
        expect(videoChain.nodeIds).toHaveLength(3)

        const shot1VideoNode = await app.waitForNode('镜头一视频')
        const shot2VideoNode = await app.waitForNode('镜头二视频')
        const shot3VideoNode = await app.waitForNode('镜头三视频')

        await sendFollowUp(app.page, THREE_SHOT_PROMPTS.generateShotVideos)

        // 镜头 1 视频审批与完成
        await app.approveSpend()
        await expectVideoNodeCompleted(shot1VideoNode, '镜头一视频')

        // 在媒体播放器中验证镜头 1 视频可正常加载播放
        await shot1VideoNode.locator('button[aria-haspopup="dialog"][aria-label="镜头一视频"]').click()
        const viewer = app.page.getByRole('dialog', { name: /Media viewer|媒体查看器/ })
        const videoElement = viewer.locator('video')
        await expect(videoElement).toBeVisible()
        await expect(videoElement).toHaveAttribute('src', /\/hua\/media\//)
        await expect.poll(() => videoElement.evaluate(el => (el as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1)
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step6-video-player.png') })
        await app.page.keyboard.press('Escape')
        await expect(viewer).toHaveCount(0)
        await expect(app.page.locator('[data-card-kind="video"] figure video')).toBeVisible()

        // 镜头 2 视频审批与完成（首帧接续镜头 1 尾帧）
        await app.approveSpend()
        await expectVideoNodeCompleted(shot2VideoNode, '镜头二视频')

        // 镜头 3 视频审批，并通过 beforeVideoPoll 门控停在 running 状态以测试重启恢复
        shot3GateArmed = true
        await app.approveSpend()
        await expect.poll(() => shot3Polling).toBe(true)
        await expect(shot3VideoNode.locator('[data-run-status="running"]').first()).toBeVisible()
        await expect(app.page.getByText(/三段视频均已完成生成/)).toHaveCount(0)

        expect(readRunningTaskCount(home)).toBe(1)
        const pending = readThirdShot(home)
        expect(pending).toMatchObject({ status: 'running', sessionId: expect.any(String), mediaId: null, delivery: null })
        await app.page.screenshot({ path: test.info().outputPath('three-shot-step7-before-restart.png') })

        // ── 步骤 7：视频任务运行中关闭应用并重启，自动恢复且不重复提交 ──
        const pageAfterRestart = await app.restart()
        shot3Gate.resolve()
        await app.reopenCanvas()

        const recoveredShot3VideoNode = await app.waitForNode('镜头三视频')
        await expectVideoNodeCompleted(recoveredShot3VideoNode, '镜头三视频')
        await expect(pageAfterRestart.getByText(/三段视频均已完成生成，第 2、3 镜已接续上一镜尾帧/)).toBeVisible()

        // 断言：重启前后不重复向厂商提交第 3 镜视频任务
        expect(providerReplay!.videoTaskIds).toHaveLength(3)
        expect(providerReplay!.videoRequests).toHaveLength(3)

        // 断言：第 2、3 镜视频请求分别消费了第 1、2 镜视频的尾帧媒体对象（非第 1 镜首帧图）
        const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
        try {
          assertShotContinuity(db, providerReplay!.videoRequests)
        } finally {
          db.close()
        }

        // 断言：数据库任务与投递状态完整，资产与文档 v2 均保留
        expect(countSucceededTasks(home)).toBe(8)
        await expect.poll(() => readPendingDeliveries(home)).toBe(0)
        await expect.poll(() => readThirdShot(home)).toEqual({
          ...pending,
          status: 'succeeded',
          mediaId: expect.any(String),
          delivery: 'delivered',
          recipient: pending.sessionId,
        })
        expect(readLatestDocumentVersion(home)).toMatchObject({
          version: 2,
          containsEdit: true,
        })
        await pageAfterRestart.screenshot({ path: test.info().outputPath('three-shot-step7-restarted-complete.png') })

        // ── 步骤 8：人在画布上替换第 2 镜生效版本，Agent 通过事实注入感知 ──
        await pageAfterRestart.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
        // 第三镜卡片的接续标签也含「镜头二视频」，按节点 ID 定位。
        const nodeById = (id: string) => pageAfterRestart.locator(`.react-flow__node[data-id="${id}"]`)
        const shot1VideoCard = nodeById(videoChain.shot1VideoId)
        const recoveredShot2VideoNode = nodeById(videoChain.shot2VideoId)

        // 适应视图后三张卡片都在视口内：封面和接续尾帧经 FFmpeg 派生后应能解码。
        for (const [card, title] of [
          [shot1VideoCard, '镜头一视频'],
          [recoveredShot2VideoNode, '镜头二视频'],
          [recoveredShot3VideoNode, '镜头三视频'],
        ] as const) {
          await expectDecoded(card.getByRole('img', { name: title, exact: true }), 'poster', SAMPLE_SHOT_METADATA.width)
        }
        for (const card of [recoveredShot2VideoNode, recoveredShot3VideoNode]) {
          const continuation = card.getByTestId('video-continuation-preview')
          await expectDecoded(continuation.locator('img'), 'tail_frame', SAMPLE_SHOT_METADATA.width)
          await expect(continuation).toHaveAttribute('data-continuation-state', 'ready')
        }
        await pageAfterRestart.screenshot({ path: test.info().outputPath('three-shot-step8-covers.png') })

        // 已完成节点与 mina 一致：点击画面选中，不打开查看器。
        const inspector = pageAfterRestart.getByTestId('generation-composer')
        await selectByPicture(await app.waitForNode('镜头一首帧'), inspector, '镜头一首帧')
        await expect(pageAfterRestart.getByRole('dialog')).toHaveCount(0)

        // 检查器会遮住相邻镜头，先在适应视图的留白处取消选中。
        const switchInspector = async (node: Locator, title: string) => {
          await pageAfterRestart.locator('.react-flow__pane').click({ position: { x: 10, y: 100 } })
          await expect(inspector).toBeHidden()
          await selectByPicture(node, inspector, title)
        }
        await switchInspector(recoveredShot2VideoNode, '镜头二视频')
        await expect(pageAfterRestart.getByRole('dialog')).toHaveCount(0)
        // Seedance 的第 0 个输出是视频，同批的尾帧图也出现在版本画廊。
        const videoVersions = (node: Locator) => node.getByTestId(/^version-select-task:.*:0$/)
        await expect(videoVersions(recoveredShot2VideoNode)).toHaveCount(1)
        const original = videoVersions(recoveredShot2VideoNode)
        await expect(original).toHaveAttribute('aria-pressed', 'true')
        const originalKey = (await original.getAttribute('data-testid'))?.slice('version-select-'.length)
        if (!originalKey) throw new Error('缺少镜头二原始版本键')
        await inspector.getByTestId('node-run-button').click()

        await expect(videoVersions(recoveredShot2VideoNode)).toHaveCount(2)

        // 第三镜基于新版重跑后应恢复为最新，才能区分手动切换与自动选新造成的过期。
        const stale = recoveredShot3VideoNode.getByTestId('node-stale-badge')
        await switchInspector(recoveredShot3VideoNode, '镜头三视频')
        await expect(videoVersions(recoveredShot3VideoNode)).toHaveCount(1)
        await inspector.getByTestId('node-run-button').click()
        await expect(videoVersions(recoveredShot3VideoNode)).toHaveCount(2)
        await expect(stale).toHaveCount(0)
        await switchInspector(recoveredShot2VideoNode, '镜头二视频')
        const originalItem = recoveredShot2VideoNode.getByTestId(`version-select-${originalKey}`)
        await expect(originalItem).toHaveAttribute('aria-pressed', 'false')
        await app.selectNodeVersion(recoveredShot2VideoNode, { versionKey: originalKey })
        await expect(stale).toBeVisible()
        await expect(stale).toHaveAttribute('title', /镜头二视频 (has a new version|已?换了版本)/)
        await sendFollowUp(pageAfterRestart, THREE_SHOT_PROMPTS.verifyShot2Version)
        await expect(pageAfterRestart.getByText(
          expectedVersionReply(videoChain.shot2VideoId, originalKey),
          { exact: true },
        )).toBeVisible()
        await pageAfterRestart.screenshot({ path: test.info().outputPath('three-shot-step8-version-awareness.png') })

        // 终态再次确认未读写 ~/.dsh
        expect(existsSync(join(home, '.dsh'))).toBe(false)
      } catch (error) {
        if (!app.page.isClosed()) await app.page.screenshot({ path: test.info().outputPath('three-shot-failure.png') })
        throw error
      } finally {
        shot3Gate.resolve()
      }
    }, {
      llm: createThreeShotLlmServer,
      mediaImport: true,
      asyncProviders: {
        videoPollsBeforeSuccess: 1,
        beforeVideoPoll: async (taskId, pollAttempt) => {
          if (shot3GateArmed && taskId === 'cgt-e2e-003' && pollAttempt === 0) {
            shot3Polling = true
            await shot3Gate.promise
          }
        },
      },
    })
  })
})

async function sendFollowUp(page: Page, text: string): Promise<void> {
  const textbox = page.getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ })
  await expect(textbox).toBeVisible()
  await textbox.fill(text)
  await page.getByRole('button', { name: /Send message|发送消息/ }).click()
}

/**
 * 点击节点画面选中节点。视频节点的中央是播放键，所以点画面左侧四分之一处。
 */
async function selectByPicture(node: Locator, inspector: Locator, title: string): Promise<void> {
  const card = node.locator('article')
  const box = await card.boundingBox()
  if (!box) throw new Error(`节点「${title}」不在画面上`)
  await card.click({ position: { x: box.width / 4, y: box.height / 2 } })
  await expect(inspector).toHaveAttribute('aria-label', title)
}

async function returnToCanvas(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Canvas|画布)$/ }).click()
  const surface = page.locator('[data-canvas-surface="true"]')
  const canvasButton = page.getByRole('button', { name: /Untitled canvas 1|未命名画布 1/ }).first()
  // 画布列表异步加载：等到画布已打开或列表项出现，再决定是否点击。
  await expect(surface.or(canvasButton).first()).toBeVisible()
  if (await canvasButton.isVisible()) await canvasButton.click()
  await expect(surface).toBeVisible()
}

async function expectAssetDetailHasLoadedImage(assetsBoard: Locator, assetItem: Locator): Promise<void> {
  await assetItem.click()
  const detailPanel = assetsBoard.getByTestId('hua-asset-detail-panel')
  await expect(detailPanel).toBeVisible()
  const galleryImg = detailPanel.getByTestId('hua-asset-gallery-section').locator('img').first()
  await expect(galleryImg).toBeVisible()
  await expect.poll(() =>
    galleryImg.evaluate(el => (el as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(0)
}

async function expectImageNodeCompleted(node: Locator): Promise<void> {
  await expect.poll(() =>
    node.getByRole('img').first().evaluate(el => (el as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(0)
}

async function expectVideoNodeCompleted(node: Locator, title: string): Promise<void> {
  await expect(node.getByRole('button', { name: title, exact: true })).toBeVisible()
  await expect(node.locator('[data-run-status="running"], [data-run-status="submitting"], [data-run-status="queued"]')).toHaveCount(0)
}

function countGenTasks(home: string): number {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare('SELECT COUNT(*) AS count FROM gen_tasks').get() as { count: number }
    return Number(row.count)
  } finally {
    db.close()
  }
}

function countSucceededTasks(home: string): number {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM gen_tasks WHERE status = 'succeeded'").get() as { count: number }
    return Number(row.count)
  } finally {
    db.close()
  }
}

function readRunningTaskCount(home: string): number {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM gen_tasks WHERE status IN ('queued', 'submitting', 'running')").get() as { count: number }
    return Number(row.count)
  } finally {
    db.close()
  }
}

function readPendingDeliveries(home: string): number {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM gen_task_deliveries WHERE state != 'delivered'").get() as { count: number }
    return Number(row.count)
  } finally {
    db.close()
  }
}

function readThirdShot(home: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const task = db.prepare(`
      SELECT t.id, t.status, json_extract(t.origin_json, '$.initiator.sessionId') AS sessionId,
             r.media_id AS mediaId, d.state AS delivery, d.session_id AS recipient
      FROM gen_tasks t
      LEFT JOIN gen_task_resources r ON r.task_id = t.id AND r.role = 'output' AND r.slot = 'default' AND r.ordinal = 0
      LEFT JOIN gen_task_deliveries d ON d.task_id = t.id AND d.status_version = t.status_version
      WHERE t.provider_task_id = 'cgt-e2e-003'
    `).get()
    if (!task) throw new Error('未找到镜头三视频任务')
    return task
  } finally {
    db.close()
  }
}

function readLatestCanvasId(home: string): string {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare('SELECT id FROM canvases ORDER BY created_at DESC LIMIT 1').get() as { id: string } | undefined
    if (!row?.id) throw new Error('Expected a canvas row in hua.db')
    return row.id
  } finally {
    db.close()
  }
}

function readLatestDocumentVersion(home: string): { version: number; containsEdit: boolean } {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const row = db.prepare(
      'SELECT version, content FROM document_versions ORDER BY version DESC LIMIT 1',
    ).get() as { version: number; content: string } | undefined
    if (!row) throw new Error('Expected a document_versions row in hua.db')
    return {
      version: Number(row.version),
      containsEdit: row.content.includes('船灯在雾中闪烁亮起'),
    }
  } finally {
    db.close()
  }
}
