/** 唯一助手跨程序、画布、生成和电脑操作的离线验收。 */
import { execFileSync } from 'node:child_process'
import { existsSync, globSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'playwright/test'
import { captureThemes, cutShots, dropVideo, expectShotSequence, openFirstSession, sendOrdinaryMessage, useChinese } from './helpers/creation.ts'
import { checkNarrowAudio, expectDecoded, seekToMiddle } from './helpers/media.ts'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer, resolveGenerationOutcome, type ScriptedLlmReply, type ScriptedToolCall } from './fixtures/three-shot-llm.ts'
import { loadSampleShotMp4, SAMPLE_SHOT_MP4_PATH } from './fixtures/three-shot-media.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

type App = Parameters<Parameters<typeof withApp>[0]>[0]
type History = ReturnType<typeof collectInvocations>
type Step = ScriptedToolCall | ((history: History, tools: readonly string[]) => ScriptedLlmReply)
test.setTimeout(150_000)

const recap = '回顾一下刚才的操作。'
const ffmpegRoot = process.env.HUA_FFMPEG_ROOT
const ffmpeg = `LD_LIBRARY_PATH='${ffmpegRoot}/lib' '${ffmpegRoot}/bin/ffmpeg' -v error`

/** 只根据本轮模型收到的工具结果前进，重启后从新的模型请求读回完整记录。 */
function scenario(prompt: string, steps: Step[], done: string) {
  let history: History = []
  let restored: History = []
  return {
    llm: ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, (blocks, tools) => {
      if (blocks.some(block => block.text?.includes(recap))) {
        restored = collectInvocations(blocks)
        return '操作记录已读回。'
      }
      const start = blocks.findLastIndex(block => block.text?.includes(prompt))
      if (start < 0) return '好的'
      history = collectInvocations(blocks.slice(start))
      const failure = history.find(call => !call.ok)
      if (failure) return `操作失败：${failure.text}`
      const step = steps[history.length]
      const reply = typeof step === 'function' ? step(history, tools) : step ?? done
      if (typeof reply !== 'string' && !tools.includes(reply.name)) return `未提供工具 ${reply.name}`
      return reply
    }),
    async completed(app: App, reply = done) {
      await expect(app.page.getByText(reply, { exact: true }).first()).toBeVisible()
      if (reply === done) expect(history).toHaveLength(steps.length)
      expect(history.every(call => call.ok && call.id && call.text)).toBe(true)
      return history
    },
    async replay(app: App) {
      const original = history
      const page = await app.restart()
      await app.reopenCanvas()
      await page.locator('main[data-mode] aside [data-composer-input]').fill(recap)
      await page.keyboard.press('Enter')
      await expect(page.getByText('操作记录已读回。', { exact: true })).toBeVisible()
      expect(restored).toEqual(original)
    },
  }
}

/** 按模型请求中的调用 ID 撤销、重做，观察桌面端收到的画布变化。 */
async function checkHistory(app: App, callId: string, selector: string, count: number) {
  const { port, token } = JSON.parse(await readFile(join(app.home, 'e2e-control.json'), 'utf8'))
  const items = app.page.locator(selector)
  await expect(items).toHaveCount(count)
  for (const action of ['undo', 'redo']) {
    const response = await fetch(`http://127.0.0.1:${port}/agent-history`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ callId, action }),
    })
    expect(await response.text()).toBe(action === 'undo' ? 'undone' : 'available')
    await expect(items).toHaveCount(action === 'undo' ? count - 1 : count)
  }
}

function nodeId(result: string) {
  const id = /^([\da-f-]{36}) \[/m.exec(result)?.[1]
  if (!id) throw new Error(`缺少节点 ID：${result}`)
  return id
}

test('混合时长分镜重启后整批调整，单独确认才插入画布', async () => {
  const prompt = '把渡口的三镜分镜放到画布上，先别生成'
  const shotIds = ['sh_dock', 'sh_boat', 'sh_note']
  const content = [
    '#shot 1 [sh_dock] - 渡口', 'duration: 2s', '---', '雾港栈桥，灯塔熄灭。',
    '#shot 2 [sh_boat] - 靠岸', 'duration: 3s', '---', '木船停在栈桥边。',
    '#shot 3 [sh_note] - 接信', 'duration: 6s', '---', '林岚接过密信。',
  ].join('\n')
  const agent = scenario(prompt, [
    { name: 'doc_create', input: { kind: 'storyboard', title: '渡口分镜', content } },
    calls => ({ name: 'compile_shots', input: {
      storyboard: { documentId: /[\da-f-]{36}/.exec(calls[0].text)?.[0], version: 1 },
      shotIds, video: { model: THREE_SHOT_VIDEO_MODEL_KEY, params: {} },
    } }),
  ], '前两镜不足 4 秒，请查看编译报告。')
  await withApp(async app => {
    await useChinese(app.page)
    await app.openCanvas()
    await app.chat(prompt)
    const calls = await agent.completed(app)
    expect(calls[1].text).toContain('duration_clamped')
    const page = await app.restart()
    await app.reopenCanvas()
    await app.resizeWindow(1440, 900)
    await page.locator('button[data-turn-process][aria-expanded="false"]').last().click()
    await page.getByRole('button', { name: /^(Called tools|已调用工具)$/ }).last().click()
    const card = page.locator('[data-card-kind="chain"]').filter({ hasText: '镜头转视频' })
    await card.getByRole('button', { name: '审阅最新结果' }).click()
    const insert = card.getByRole('button', { name: '插入画布' })
    const adjust = card.getByRole('button', { name: '整批调整到最近可用时长' })
    const nodes = page.locator('.react-flow__node-video_generation')
    await expect(insert).toBeDisabled()
    await expect(card.getByRole('button', { name: '镜头 1 · 渡口' })).toBeVisible()
    await expect(card).toContainText('文字生成视频 · 时长需要调整')
    await expect(card).toContainText('可选 4–15 秒')
    await expect(card).not.toContainText(/sh_|text_to_video|阻塞|[a-f0-9-]{36}/)
    await expect(card.getByText(/最近可用 4 秒/)).toHaveCount(2)
    await expect(card.getByText(/要求 6 秒 · 可选/)).toHaveCount(1)
    await adjust.scrollIntoViewIfNeeded()
    await captureThemes(page, 'shot-durations')
    await adjust.click()
    await expect(insert).toBeEnabled()
    await expect(card.getByText(/要求 4 秒 · 可选/)).toHaveCount(2)
    await expect(card).not.toContainText(/时长需要调整|sh_|text_to_video/)
    await expect(card.getByText(/要求 6 秒 · 可选/)).toHaveCount(1)
    await expect(nodes).toHaveCount(0)
    await insert.click()
    await expect(nodes).toHaveCount(3)
  }, { mediaImport: true, asyncProviders: {}, llm: agent.llm })
})

function groupId(result: string) {
  const id = /groupId 为 ([\da-f-]{36})/.exec(result)?.[1]
  if (!id) throw new Error(`缺少组 ID：${result}`)
  return id
}

test('助手编写程序渲染旋转立方体，接为参考并经一次确认生成视频', async () => {
  const prompt = '渲染一个旋转立方体的 3D 视频，放到画布上当参考，再生成一段视频'
  const agent = scenario(prompt, [
    { name: 'write', input: { file_path: 'cube.cjs', content: await readFile(new URL('./fixtures/cube.cjs', import.meta.url), 'utf8') } },
    { name: 'bash', input: { command: `node cube.cjs | ${ffmpeg} -f rawvideo -pix_fmt rgb24 -s 320x320 -r 24 -i - -c:v libvpx -pix_fmt yuv420p cube.webm`, description: '渲染旋转立方体' } },
    { name: 'canvas_import_media', input: { files: [{ path: 'cube.webm', title: '旋转立方体' }] } },
    { name: 'canvas_add_nodes', input: { nodes: [{
      nodeType: 'video_generation', title: '立方体变奏', prompt: '沿用参考中立方体的旋转轨迹', model: THREE_SHOT_VIDEO_MODEL_KEY,
    }] } },
    calls => ({ name: 'canvas_connect', input: { edges: [{
      kind: 'media', targetSlot: 'referenceVideos', source: nodeId(calls[2].text), target: nodeId(calls[3].text),
    }] } }),
    { name: 'canvas_set_default', input: { kind: 'video', model: THREE_SHOT_VIDEO_MODEL_KEY } },
    calls => ({ name: 'generate_video', input: { nodeId: nodeId(calls[3].text) } }),
  ], '已提交立方体视频。')
  await withApp(async app => {
    const { page, providerReplay } = app
    await app.openCanvas()
    await app.chat(prompt)
    await app.waitForApprovalPrompt()
    const approval = page.locator('[data-approval-card="interactive"]')
    await expect(approval).toHaveCount(1)
    const approvedCall = await approval.getAttribute('data-call-id')
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await expect(page.locator('.react-flow__node video').first()).toHaveJSProperty('videoWidth', 320)
    expect(providerReplay!.videoRequests).toHaveLength(0)
    await app.approveSpend()
    const calls = await agent.completed(app)
    expect(approvedCall).toBe(calls[6].id)
    const mediaId = /mediaId (\S+)/.exec(calls[2].text)?.[1]
    expect(mediaId).toBeTruthy()
    await expect.poll(() => providerReplay!.videoRequests.length).toBe(1)
    expect(providerReplay!.videoRequests[0].body.content).toContainEqual({
      type: 'video_url', role: 'reference_video', video_url: { url: `${providerReplay!.logicalOrigin}/inputs/${mediaId}` },
    })
    const output = page.locator(`.react-flow__node[data-id="${nodeId(calls[3].text)}"]`)
    await expect(output.getByRole('button', { name: '立方体变奏', exact: true })).toBeVisible()
    await checkHistory(app, calls[4].id!, '.react-flow__edge', 1)
    await agent.replay(app)
    expect(providerReplay!.videoRequests).toHaveLength(1)
  }, { mediaImport: true, asyncProviders: {}, llm: agent.llm })
})

test('助手把两个镜头编入嵌套组，经一次确认按连线运行整组', async () => {
  const prompt = '把两个镜头编成一组，再和场景备注放进同一组，然后运行整组'
  const agent = scenario(prompt, [
    { name: 'canvas_add_nodes', input: { nodes: [
      { nodeType: 'video_generation', title: '船灯亮起', prompt: '雾中亮起两盏船灯', model: THREE_SHOT_VIDEO_MODEL_KEY, params: { durationSeconds: 5, returnLastFrame: true } },
    ] } },
    { name: 'canvas_add_nodes', input: { nodes: [
      { nodeType: 'video_generation', title: '木船靠岸', prompt: '木船破雾靠岸', model: THREE_SHOT_VIDEO_MODEL_KEY, params: { durationSeconds: 5 } },
    ] } },
    { name: 'canvas_add_nodes', input: { nodes: [
      { title: '港口设定', text: '雨夜老港口，栈桥尽头有两盏船灯。' },
    ] } },
    calls => ({ name: 'canvas_connect', input: { edges: [{ kind: 'continuation', source: nodeId(calls[0].text), target: nodeId(calls[1].text) }] } }),
    calls => ({ name: 'canvas_group', input: { nodeIds: [nodeId(calls[0].text), nodeId(calls[1].text)], title: '靠岸' } }),
    calls => ({ name: 'canvas_group', input: { nodeIds: [groupId(calls[4].text), nodeId(calls[2].text)], title: '雾港' } }),
    calls => ({ name: 'flow_run', input: { groupId: groupId(calls[5].text) } }),
  ], '已提交整组运行。')
  await withApp(async app => {
    const { page, providerReplay } = app
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await app.chat(prompt)
    await app.waitForApprovalPrompt()
    const approval = page.locator('[data-approval-card="interactive"]')
    await expect(approval).toHaveCount(1)
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(2)
    expect(providerReplay!.videoRequests).toHaveLength(0)
    await page.getByRole('button', { name: '适应视图', exact: true }).click()
    await page.waitForTimeout(400)
    await captureThemes(page, 'agent-group-approval')
    await app.approveSpend()
    const calls = await agent.completed(app)
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const [opening, landing] = [0, 1].map(index => nodeId(calls[index].text))
    const [inner, outer] = [4, 5].map(index => groupId(calls[index].text))
    await expect(node(inner).locator('[data-group-member-count]')).toHaveAttribute('data-group-member-count', '2')
    await expect(node(outer).locator('[data-group-header] strong').first()).toHaveText('雾港')
    for (const id of [opening, landing]) await expect(node(id).locator('[data-run-status="succeeded"]').first()).toBeVisible()
    expect(providerReplay!.videoRequests.map(request => JSON.stringify(request.body.content))).toEqual([
      expect.stringContaining('雾中亮起两盏船灯'), expect.stringMatching(/木船破雾靠岸.*first_frame/),
    ])
    await captureThemes(page, 'agent-group-done')
    await agent.replay(app)
    await expect(app.page.locator('.react-flow__node-node_group')).toHaveCount(2)
    expect(providerReplay!.videoRequests).toHaveLength(2)
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 1 }, llm: agent.llm, patch: chineseLocale })
})

/** 逆序放入两段画面相反的素材，画布位置和导入顺序都与镜号相反。 */
async function dropShots(app: App) {
  await app.resizeWindow(1440, 900)
  await app.openCanvas()
  await expect(app.page.getByTestId('canvas-compose')).toBeDisabled()
  for (const shot of [2, 1] as const) {
    await dropVideo(app.page, shot)
  }
}

test('0.1 秒片段与 120 秒视频混排时，鼠标可分别裁剪两端和拖动换序', async () => {
  const longVideo = execFileSync(join(ffmpegRoot!, 'bin/ffmpeg'), [
    '-v', 'error', '-stream_loop', '59', '-i', SAMPLE_SHOT_MP4_PATH,
    '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  ], { env: { ...process.env, LD_LIBRARY_PATH: join(ffmpegRoot!, 'lib') } })
  await withApp(async app => {
    const { page } = app
    await useChinese(page)
    await app.openCanvas()
    await dropVideo(page, 1, longVideo)
    await dropVideo(page, 2)
    await page.getByTestId('canvas-compose').click()
    const dialog = page.getByTestId('canvas-compose-dialog')
    await expect(dialog.getByRole('checkbox')).toHaveCount(2)
    await dialog.getByRole('button', { name: '全部加入' }).click()
    const clips = dialog.getByRole('group', { name: /^片段/ })
    // S02 放在左边，虽然最后导入，也应先于右边的长片段。
    await expect(clips.locator('strong')).toHaveText(['S02.mp4', 'S01.mp4'])
    const first = clips.first()
    const start = dialog.getByLabel('起点', { exact: true })
    const end = dialog.getByLabel('终点', { exact: true })
    await start.fill('0.5')
    await end.fill('0.6')
    await expect(dialog.getByText(/成片时长 120\.1 秒/)).toBeVisible()
    for (const poster of await clips.locator('img').all()) await expectDecoded(poster, 'poster', 128)
    await captureThemes(page, 'canvas-short-clip')

    for (const [edge, direction] of [['裁剪起点', -1], ['裁剪终点', 1]] as const) {
      const grip = (await first.getByRole('button', { name: edge }).boundingBox())!
      const width = (await first.boundingBox())!.width
      const x = grip.x + grip.width / 2
      const y = grip.y + grip.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + direction * width, y, { steps: 4 })
      await page.mouse.up()
      await expect(start).toHaveValue(direction < 0 ? '0.4' : '0.5')
      await expect(end).toHaveValue(direction > 0 ? '0.7' : '0.6')
      await start.fill('0.5')
      await end.fill('0.6')
    }
    await first.locator('button[aria-pressed]').dragTo(clips.last(), { targetPosition: { x: 80, y: 50 } })
    await expect(clips.locator('strong')).toHaveText(['S01.mp4', 'S02.mp4'])
  }, { mediaImport: true, asyncProviders: {} })
})

test('新建独立画布，导入两段视频，成片后重启并另存为', async () => {
  test.skip(process.platform !== 'linux', '保存对话框使用 Linux zenity 替身')
  await withApp(async app => {
    await useChinese(app.page)
    await dropShots(app)
    const { page } = app
    const entry = page.getByTestId('canvas-compose')
    await expect(entry).toBeEnabled()
    await captureThemes(page, 'canvas-video')
    await entry.click()
    const dialog = page.getByTestId('canvas-compose-dialog')
    const modal = page.getByRole('dialog').filter({ has: dialog })
    await expect(modal).toHaveCSS('width', '1280px')
    await expect(modal).toHaveCSS('height', '836px')
    await expect(modal).not.toHaveCSS('border-radius', '0px')
    const videos = dialog.getByRole('checkbox')
    await expect(videos).toHaveCount(2)
    await videos.first().check()
    await videos.last().check()
    for (const poster of await dialog.locator('img').all()) await expectDecoded(poster, 'poster', 128)
    await captureThemes(page, 'canvas-picker')
    await dialog.getByRole('button', { name: '添加片段 (2)' }).click()
    const clips = dialog.getByRole('group', { name: /^片段/ })
    const first = clips.first().locator('button[aria-pressed]')
    await expect(dialog.locator('video')).toHaveJSProperty('videoWidth', 128)
    const original = await first.locator('strong').innerText()
    await first.dragTo(clips.last())
    await expect(first.locator('strong')).not.toHaveText(original)
    await first.press('ArrowRight')
    await expect(first.locator('strong')).toHaveText(original)
    await first.click()
    const start = dialog.getByLabel('起点', { exact: true })
    const grip = await clips.first().getByRole('button', { name: '裁剪起点' }).boundingBox()
    const box = await clips.first().boundingBox()
    const x = grip!.x + grip!.width / 2
    const y = grip!.y + grip!.height / 2
    await page.mouse.move(x, y)
    await expect(clips.first().getByRole('button', { name: '裁剪起点' })).toHaveCSS('cursor', 'ew-resize')
    await page.mouse.down()
    await page.mouse.move(x + box!.width / 10, y, { steps: 4 })
    await page.mouse.up()
    await expect(start).toHaveValue('0.2')
    await dialog.getByLabel('终点', { exact: true }).fill('0.1')
    await expect(clips.first().getByRole('alert')).toContainText('终点')
    await dialog.getByLabel('终点', { exact: true }).fill('2')
    await dialog.getByLabel('叠化转场').fill('0.3')
    await expect(dialog.getByText(/成片时长 3.5 秒/)).toBeVisible()
    await captureThemes(page, 'canvas-cut')
    await dialog.getByRole('button', { name: '+ 字幕' }).click()
    await dialog.getByLabel('字幕内容').fill('第一幕')
    await dialog.getByRole('button', { name: /第一幕 ·/ }).click()
    await dialog.getByRole('button', { name: '移除' }).click()
    await dialog.getByRole('button', { name: '+ 配乐' }).click()
    const wav = join(app.home, '雨夜.wav')
    execFileSync(join(ffmpegRoot!, 'bin/ffmpeg'), [
      '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', wav,
    ], { env: { ...process.env, LD_LIBRARY_PATH: join(ffmpegRoot!, 'lib') } })
    const chooser = page.waitForEvent('filechooser')
    await dialog.getByRole('button', { name: '上传音频' }).click()
    await (await chooser).setFiles(wav)
    await expect(dialog.getByLabel('开始位置')).toHaveValue('0')
    await expect(dialog.getByLabel('终点', { exact: true })).toHaveValue('3.5')
    await dialog.getByLabel('音量（%）').fill('65')
    await dialog.getByRole('button', { name: '更换配乐' }).click()
    const sound = dialog.getByLabel('雨夜.wav', { exact: true })
    await expect(dialog.getByText('5.0 秒', { exact: true })).toBeVisible()
    await checkNarrowAudio(dialog.locator('[data-audio-player]'), 160)
    await sound.evaluate(async (player: HTMLAudioElement) => { await player.play() })
    await expect.poll(() => sound.evaluate((player: HTMLAudioElement) => player.currentTime)).toBeGreaterThan(0)
    await sound.evaluate((player: HTMLAudioElement) => { player.pause() })
    await captureThemes(page, 'soundtrack-picker')
    await dialog.getByRole('button', { name: '使用 雨夜.wav' }).click()
    await expect(dialog.getByLabel('音量（%）')).toHaveValue('65')
    await expect(dialog.getByText(/成片时长 3.5 秒/)).toBeVisible()
    await captureThemes(page, 'canvas-tracks')
    await app.resizeWindow(1024, 700)
    await expect(modal).toHaveCSS('width', '960px')
    await expect(modal).toHaveCSS('height', '636px')
    await expect(dialog.getByRole('button', { name: '导出剪辑素材' })).toBeInViewport()
    const submit = dialog.getByRole('button', { name: '合成', exact: true })
    await expect(submit).toBeEnabled()
    await expect(submit).toBeInViewport()
    await captureThemes(page, 'canvas-cut-compact')
    await submit.click()
    const preview = dialog.getByLabel('最近成片')
    await expect(preview).toHaveJSProperty('videoWidth', 1920, { timeout: 60000 })
    const resumed = await app.restart()
    await app.resizeWindow(1440, 900)
    await resumed.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '资产', exact: true }).click()
    const library = resumed.getByTestId('hua-library')
    await library.getByRole('button', { name: '成片', exact: true }).click()
    const finalCut = library.getByTestId('hua-library-movie')
    await expect(finalCut).toHaveCount(1)
    await expect(finalCut).toContainText('0:04')
    await expectDecoded(finalCut.locator('img'), 'thumb', 512)
    await library.getByRole('button', { name: '视频', exact: true }).click()
    await expect(library.getByTestId('hua-library-video')).toHaveCount(2)
    await library.getByRole('searchbox').fill('s01.mp4')
    await expect(library.getByTestId('hua-library-video')).toHaveCount(1)
    await expect(library.getByRole('button', { name: 'S01.mp4', exact: true })).toBeVisible()
    await app.reopenCanvas()
    await resumed.getByTestId('canvas-compose').click()
    const restored = resumed.getByTestId('canvas-compose-dialog')
    await expect(restored.getByLabel('最近成片')).toHaveJSProperty('videoWidth', 1920)
    const report = await seekToMiddle(restored.getByLabel('最近成片'))
    expect(report.resumedAt).toBeGreaterThan(report.position)
    await expect(restored.getByText(/只读|已提交/)).toHaveCount(0)
    await restored.getByRole('button', { name: '导出剪辑素材' }).click()
    await expect(restored.getByText('已导出剪辑素材包')).toBeVisible()
    await expect(restored.getByText(/未接入剪映扩展.*使用手册/)).toBeVisible()
    const materials = join(app.home, 'materials')
    expect(JSON.parse(await readFile(join(materials, 'manifest.json'), 'utf8'))).toMatchObject({
      taskId: expect.any(String), canvasId: expect.any(String),
      items: [{ role: 'clip', nodeId: expect.any(String), title: original, inMs: 200, dissolveMs: 300 }, { role: 'clip', nodeId: expect.any(String) }, { role: 'track', gain: 0.65 }],
    })
    expect(existsSync(join(materials, 'subtitles.srt'))).toBe(false)
    await restored.getByRole('button', { name: '另存为…' }).click()
    await expect(restored.getByText('已保存 movie.mp4', { exact: true })).toBeVisible()
    await captureThemes(resumed, 'canvas-movie')
    await restored.getByRole('button', { name: '继续修改' }).click()
    await expect(restored.getByLabel('起点', { exact: true })).toHaveValue('0.2')
    await expect(restored.getByLabel('叠化转场')).toHaveValue('0.3')
    const probe = execFileSync(join(ffmpegRoot!, 'bin/ffprobe'), [
      '-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', join(app.home, 'movie.mp4'),
    ], { encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: join(ffmpegRoot!, 'lib') } })
    const movie = JSON.parse(probe)
    expect(Number(movie.format.duration)).toBeCloseTo(3.5, 1)
    expect(movie.streams).toContainEqual({ codec_type: 'audio' })
  }, { mediaImport: true, asyncProviders: {}, saveMovie: true })
})

const exportShots = { name: 'canvas_export_media', input: { directory: 'shots', kinds: ['video'] } }

async function checkExports(app: App) {
  const [manifest] = globSync('**/shots/manifest.json', { cwd: app.home })
  const folder = join(app.home, dirname(manifest))
  const { order, items } = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
  expect(order).toBe('storyboard')
  expect(items).toHaveLength(2)
  for (const shot of [1, 2] as const) {
    const item = items[shot - 1]
    expect(item).toMatchObject({ title: `S0${shot}.mp4`, kind: 'video', durationMs: 2000 })
    expect(await readFile(join(folder, item.fileName))).toEqual(await loadSampleShotMp4(shot))
  }
  return folder
}

test('助手把用户提供的音频导入当前画布并作为配乐合成', async () => {
  const prompt = '把我给的 rain.wav 作为配乐放在全部画布视频下，音量 60%，合成成片'
  const agent = scenario(prompt, [
    { name: 'bash', input: {
      command: `${ffmpeg} -f lavfi -i sine=frequency=440:duration=3 rain.wav`, description: '在当前会话工作区准备测试音频',
    } },
    { name: 'canvas_import_media', input: { files: [{ path: 'rain.wav' }] } },
    { name: 'read_cut', input: { fromCanvas: true } },
    calls => {
      const mediaId = /mediaId (\S+)/.exec(calls[1].text)?.[1]
      const { draft } = JSON.parse(calls[2].text)
      return { name: 'compose_final_cut', input: { fromCanvas: true, edl: {
        ...draft, tracks: [{ mediaId, inMs: 0, outMs: 3000, atMs: 0, gain: 0.6 }],
      } } }
    },
  ], '配乐合成已提交。')
  await withApp(async app => {
    await useChinese(app.page)
    await dropShots(app)
    await app.chat(prompt)
    const calls = await agent.completed(app)
    expect(calls[1].text).toContain('local_upload/audio')
    expect(calls[3].text).toContain('4000 ms')
    await app.page.getByTestId('canvas-compose').click()
    await expect(app.page.getByLabel('最近成片')).toHaveJSProperty('videoWidth', 1920, { timeout: 60000 })
  }, { mediaImport: true, asyncProviders: {}, llm: agent.llm })
})

test('助手按清单剪辑画布上的全部视频并将成片导回画布', async () => {
  const prompt = '把画布上的视频都拿出来，按顺序剪成一条'
  const agent = scenario(prompt, cutShots(), '成片已放回画布。')
  await withApp(async app => {
    await dropShots(app)
    await app.chat(prompt)
    const calls = await agent.completed(app)
    const folder = await checkExports(app)
    const cut = join(folder, '..', 'cut.webm')
    expectShotSequence(cut)
    expect(calls[2].text).toContain('4000 ms')
    await expect(app.page.locator('.react-flow__node').filter({ hasText: '顺剪成片' }).locator('video')).toHaveJSProperty('videoWidth', 128)
    await checkHistory(app, calls[2].id!, '.react-flow__node-local_upload', 3)
    await agent.replay(app)
    expect(app.providerReplay!.videoRequests).toEqual([])
  }, { mediaImport: true, asyncProviders: {}, llm: agent.llm })
})

const handoff = '已打开剪映，素材和清单在 shots 文件夹。'
const manual = '当前会话没有电脑操作工具，无法打开剪映。请把 shots 文件夹中的视频按清单顺序拖入剪映。'

for (const available of [true, false]) {
  test(`用剪映剪：${available ? '授权后打开替身应用' : '电脑操作不可用时说明原因和手动导入步骤'}`, async () => {
    const prompt = '用剪映剪'
    const agent = scenario(prompt, [
      exportShots,
      (_calls, tools) => tools.includes('cua_run_code') ? {
        name: 'cua_run_code', input: { code: 'inspect((await cua.getApp("剪映")).appHandle)', description: '打开剪映' },
      } : manual,
    ], handoff)
    const patch = `
- id: hua-cua-macos
  disabled: true
- id: hua-cua-windows
  disabled: true
- id: hua-ui-cua
  disabled: true
- id: hua-cua-provider-registry
  disabled: ${!available}
${available ? `- insert:
    - id: hua-editor-fixture
      name: ${JSON.stringify(join(import.meta.dirname, 'editor-plugin.mjs'))}
` : ''}`
    await withApp(async app => {
      await dropShots(app)
      await app.chat(prompt)
      const launches = join(app.home, 'editor-launches.txt')
      if (available) {
        const consent = app.page.getByRole('region', { name: /剪映/ })
        const allow = consent.getByRole('radio', { name: /^(Allow for this session|本会话允许)$/ })
        await expect(allow).toBeVisible()
        await checkExports(app)
        expect(existsSync(launches)).toBe(false)
        await allow.click()
        await consent.getByRole('button', { name: /^(Submit|提交)$/ }).click()
      }
      const calls = await agent.completed(app, available ? handoff : manual)
      expect(calls.map(call => call.name)).toEqual(available ? ['canvas_export_media', 'cua_run_code'] : ['canvas_export_media'])
      if (!available) await checkExports(app)
      await agent.replay(app)
      if (available) expect(await readFile(launches, 'utf8')).toBe('剪映\n')
      else expect(existsSync(launches)).toBe(false)
      expect(app.providerReplay!.videoRequests).toEqual([])
    }, { mediaImport: true, asyncProviders: {}, llm: agent.llm, patch })
  })
}

const chineseLocale = '- id: locale\n  config:\n    preference: zh\n'

async function openOrdinaryChat(app: App) {
  const { page } = app
  await openFirstSession(page)
  await expect(page.getByRole('button', { name: '选择工作区', exact: true })).toHaveText('默认工作区')
}

// 输入框可写时，模型仍可能在加载。发送按钮会等到当前会话能接收草稿才启用。
async function sendDraft(app: App, text: string) {
  const input = app.page.locator('[data-composer-input][contenteditable=true]')
  await expect(input).toContainText(text)
  await app.page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(input).toHaveText('')
}

test('普通新会话生图、修改并生成视频，全程保留对话页面', async () => {
  const draw = '画一只坐在窗边的猫'
  const edit = '把这只猫改成黑猫，再用这张图片做一段视频'
  const imageDone = '窗边的猫已画好。'
  const videoDone = '黑猫视频已生成。'
  let history: History = []
  const llm = ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, blocks => {
    if (!blocks.some(block => block.text === draw)) return '好的'
    history = collectInvocations(blocks)
    const failure = history.find(call => call.failed)
    if (failure) return failure.text
    const editing = blocks.some(block => block.text === edit)
    if (!history.some(call => call.name === 'canvas_set_default')) {
      return { name: 'canvas_set_default', input: { kind: 'image', model: 'image/openai/gpt-image-1' } }
    }
    const image = history.find(call => call.name === 'canvas_add_nodes')
    if (!image) return { name: 'canvas_add_nodes', input: { nodes: [{
      nodeType: 'image_generation', title: '窗边', prompt: '窗边的橘猫', model: 'image/openai/gpt-image-1',
    }] } }
    const source = nodeId(image.text)
    if (blocks.some(block => block.text?.includes('再生成一次，保留原结果'))) {
      return { name: 'generate_image', input: { nodeId: source } }
    }
    const images = history.filter(call => call.name === 'generate_image')
    const video = history.find(call => call.name === 'generate_video')
    const latest = video ?? images.at(-1)
    if (latest) {
      const outcome = resolveGenerationOutcome(latest, blocks, history, blocks.length)
      if (outcome.state === 'needs_status') return { name: 'check_task', input: { taskId: outcome.taskId } }
      if (outcome.state !== 'succeeded') return '等待生成结果。'
      if (video) return videoDone
      if (!editing) return imageDone
    }
    if (editing && !history.some(call => call.name === 'canvas_update_node')) {
      return { name: 'canvas_update_node', input: { nodeId: source, patch: { prompt: '窗边的黑猫' } } }
    }
    if (images.length < (editing ? 2 : 1)) return { name: 'generate_image', input: { nodeId: source } }
    if (!history.some(call => call.name === 'canvas_set_default' && call.input?.kind === 'video')) {
      return { name: 'canvas_set_default', input: { kind: 'video', model: THREE_SHOT_VIDEO_MODEL_KEY } }
    }
    const target = history.filter(call => call.name === 'canvas_add_nodes')[1]
    if (!target) return { name: 'canvas_add_nodes', input: { nodes: [{
      nodeType: 'video_generation', title: '黑猫视频', prompt: '黑猫在窗边转头', model: THREE_SHOT_VIDEO_MODEL_KEY,
    }] } }
    const id = nodeId(target.text)
    if (!history.some(call => call.name === 'canvas_connect')) {
      return { name: 'canvas_connect', input: { edges: [{ kind: 'media', targetSlot: 'firstFrame', source, target: id }] } }
    }
    return { name: 'generate_video', input: { nodeId: id } }
  })
  await withApp(async app => {
    const { page, providerReplay } = app
    await app.resizeWindow(1440, 900)
    const input = page.locator('[data-composer-input][contenteditable="true"]')
    const settings = page.getByRole('dialog')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await openOrdinaryChat(app)
    const surface = page.locator('[data-canvas-surface="true"]')
    for (const [prompt, count, reply] of [[draw, 1, imageDone], [edit, 2, videoDone]] as const) {
      await sendOrdinaryMessage(page, prompt, 'Enter')
      await expect(page.locator('[data-message-bubble]').filter({ hasText: prompt })).toHaveCount(1)
      for (let i = 0; i < count; ++i) {
        await app.waitForApprovalPrompt()
        await expect(surface).toHaveCount(0)
        await app.approveSpend()
      }
      await expect(page.getByText(reply, { exact: true }).first()).toBeVisible()
      const images = page.locator('[data-card-kind="image"] figure img')
      await expect(images).toHaveCount(count)
      const result = count === 1 ? images.first() : page.locator('[data-card-kind="video"] figure video')
      await expect(result).toBeVisible()
      const card = count === 1 ? page.locator('[data-card-kind="image"]').first() : page.locator('[data-card-kind="video"]')
      await card.evaluate(el => { el.scrollIntoView({ block: 'start' }) })
      await page.mouse.move(1, 1)
      await expect.poll(() => result.evaluate(el => el.clientWidth)).toBeGreaterThan(280)
      if (count === 1) {
        await expect.poll(() => images.first().evaluate(el => el instanceof HTMLImageElement && el.naturalWidth > 0)).toBe(true)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath('image-light.png') })
        await card.getByRole('button', { name: '查看大图' }).click()
        await expect(page.getByTestId('hua-media-viewer')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(card.getByRole('link', { name: '下载' })).toHaveAttribute('download', /^窗边\.(?:png|jpg|webp)$/u)
        await card.getByRole('link', { name: '下载' }).click()
        await expect.poll(() => existsSync(join(app.home, 'download.png'))).toBe(true)
      } else {
        await result.evaluate(async el => {
          if (!(el instanceof HTMLVideoElement)) throw new Error('Expected video')
          await el.play()
        })
        await expect.poll(() => result.evaluate(el => el instanceof HTMLVideoElement && el.currentTime > 0)).toBe(true)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath('video-light.png') })
      }
      await card.getByRole('button', { name: '存入素材库' }).click()
      await card.getByLabel('素材名称').fill(count === 1 ? '窗边的猫' : '黑猫转头')
      await card.getByRole('button', { name: '素材类型 场景' }).click()
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`asset-type-${count}.png`) })
      await page.getByRole('menuitem', { name: '角色' }).click()
      await expect(card.getByRole('button', { name: '素材类型 角色' })).toBeVisible()
      await card.getByRole('button', { name: '保存', exact: true }).click()
      await expect(card.getByRole('status')).toHaveText('已存入素材库')
      await expect(surface).toHaveCount(0)
    }
    const card = page.locator('[data-card-kind="image"]').first()
    await input.fill('保留这份草稿')
    await card.getByRole('button', { name: '修改', exact: true }).click()
    await expect(input).toContainText('图片 1')
    await expect(input).toContainText('保留这份草稿')
    await expect(surface).toHaveCount(0)
    const scroll = page.locator('[data-ordinary=true] [data-conversation-scroll]')
    const position = () => scroll.evaluate(el => el.scrollTop)
    const locate = card.getByRole('button', { name: '在画布中查看' })
    await locate.evaluate(el => { el.scrollIntoView({ block: 'center' }) })
    const top = await position()
    await locate.click()
    await expect(page.locator('.react-flow__node-image_generation.selected')).toBeVisible()
    await expect(page.locator('[data-ordinary=true]')).toHaveAttribute('data-mode', 'docked')
    await expect(input).toHaveCount(1)
    await expect(input).toContainText('图片 1')
    await expect.poll(position).toBe(top)
    await card.evaluate(el => { el.scrollIntoView({ block: 'center' }) })
    for (const mode of ['light', 'dark']) {
      if (mode === 'dark') {
        await button('设置').click()
        await settings.getByRole('button', { name: '通用', exact: true }).click()
        await settings.getByRole('button', { name: '深色', exact: true }).click()
        await page.keyboard.press('Escape')
        await expect(settings).toHaveCount(0)
      }
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`split-${mode}.png`) })
    }
    expect(history.filter(call => call.name !== 'check_task').map(call => call.name)).toEqual([
      'canvas_set_default', 'canvas_add_nodes', 'generate_image', 'canvas_update_node', 'generate_image', 'canvas_set_default', 'canvas_add_nodes', 'canvas_connect', 'generate_video',
    ])
    expect(providerReplay!.imageRequests.map(request => request.prompt)).toEqual(['窗边的橘猫', '窗边的黑猫'])
    expect(providerReplay!.videoRequests).toHaveLength(1)
    expect(JSON.stringify(providerReplay!.videoRequests[0].body.content)).toContain('first_frame')
    await card.getByRole('button', { name: '重新生成' }).click()
    await app.waitForApprovalPrompt()
    expect(providerReplay!.imageRequests).toHaveLength(2)
    await app.rejectSpend()
  }, { mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 1 }, llm, patch: chineseLocale })
})

test('普通对话连续生图，重启后从结果回到画布，助手接着手改提示词并可单独撤销', async () => {
  const draw = '画一只在雾港等船的橘猫'
  const edit = '改成黑猫'
  const manual = '雾港栈桥上的黑猫，脚边有一封信'
  const follow = '保留信，加一盏灯'
  const final = `${manual}和一盏灯`
  let read = ''
  const llm = ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, blocks => {
    if (!blocks.some(block => block.text === draw)) return '雾港的猫'
    const history = collectInvocations(blocks)
    const failure = history.find(call => call.failed)
    if (failure) return failure.text
    if (!history.some(call => call.name === 'canvas_set_default')) {
      return { name: 'canvas_set_default', input: { kind: 'image', model: 'image/openai/gpt-image-1' } }
    }
    const image = history.find(call => call.name === 'canvas_add_nodes')
    if (!image) return { name: 'canvas_add_nodes', input: { nodes: [{
      nodeType: 'image_generation', title: '雾港', prompt: draw, model: 'image/openai/gpt-image-1',
    }] } }
    const id = nodeId(image.text)
    const update = (prompt: string) => ({ name: 'canvas_update_node', input: { nodeId: id, patch: { prompt } } })
    const start = blocks.findLastIndex(block => block.text?.includes(follow))
    if (start >= 0) {
      const calls = history.filter(call => call.index > start)
      if (!calls.length) return { name: 'canvas_read', input: { depth: 'full', nodeIds: [id] } }
      read = calls[0].text
      return calls.length === 1 ? update(final) : '已加灯。'
    }
    const editing = blocks.some(block => block.text?.includes(edit))
    const again = blocks.some(block => block.text?.includes('再生成一次，保留原结果'))
    if (editing && !history.some(call => call.name === 'canvas_update_node')) return update('雾港等船的黑猫')
    const images = history.filter(call => call.name === 'generate_image')
    if (images.length < (again ? 3 : editing ? 2 : 1)) return { name: 'generate_image', input: { nodeId: id } }
    const outcome = resolveGenerationOutcome(images.at(-1)!, blocks, history, blocks.length)
    if (outcome.state === 'needs_status') return { name: 'check_task', input: { taskId: outcome.taskId } }
    return outcome.state === 'succeeded' ? `第 ${images.length} 张已画好。` : '等待生成。'
  })
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    const { page } = app
    await openOrdinaryChat(app)
    const composer = () => app.page.locator('[data-composer-input][contenteditable=true]')
    const cards = () => app.page.locator('[data-card-kind="image"]')
    const action = (name: string) => cards().last().getByRole('button', { name, exact: true })
    const generated = async (count: number) => {
      await app.approveSpend()
      await expect(page.getByText(`第 ${count} 张已画好。`, { exact: true }).first()).toBeVisible()
      await expect(cards().locator('figure img')).toHaveCount(count)
      await expect(page.locator('[data-canvas-surface=true]')).toHaveCount(0)
    }
    await sendOrdinaryMessage(page, draw, 'Enter')
    await expect(page.locator('[data-message-bubble]').filter({ hasText: draw })).toHaveCount(1)
    await generated(1)
    await action('修改').click()
    await expect(composer()).toContainText('图片 1')
    await page.keyboard.insertText(edit)
    await sendDraft(app, edit)
    await expect(page.locator('[data-message-bubble]').last()).toContainText(edit)
    await generated(2)
    await action('重新生成').click()
    await generated(3)
    expect(app.providerReplay!.imageRequests.map(request => request.prompt)).toEqual([draw, '雾港等船的黑猫', '雾港等船的黑猫'])
    await page.screenshot({ path: test.info().outputPath('regenerated.png') })

    const resumed = await app.restart()
    await resumed.locator('[data-row-key^="session:"]').first().click()
    await expect(cards().locator('figure img')).toHaveCount(3)
    await action('在画布中查看').click()
    const prompt = resumed.getByRole('textbox', { name: '提示词', exact: true })
    await expect(prompt).toHaveValue('雾港等船的黑猫')
    await prompt.fill(manual)
    const id = await resumed.locator('.react-flow__node-image_generation').getAttribute('data-id')
    if (!id) throw new Error('生图节点缺少 ID')
    await expect(resumed.getByRole('button', { name: '取消引用' })).toContainText('正在说：雾港')
    await sendOrdinaryMessage(resumed, follow, 'Enter', `@雾港 ${follow}`)
    const shot = resumed.locator('.react-flow__node-image_generation')
    const editingBadge = shot.getByLabel('助手正在改', { exact: true })
    await expect(editingBadge).toBeVisible()
    const version = await shot.locator('[data-node-version]').boundingBox()
    expect(version!.x + version!.width).toBeLessThanOrEqual((await editingBadge.boundingBox())!.x)
    const message = resumed.locator('[data-message-bubble]').filter({ hasText: follow })
    await expect(message).toHaveCount(1)
    await expect(message.locator('[data-canvas-node-ref]')).toHaveAttribute('data-canvas-node-ref', id)
    await expect(resumed.getByText('已加灯。', { exact: true })).toBeVisible()
    expect(read).toContain(manual)
    await expect(prompt).toHaveValue(final)
    await resumed.locator('button[data-turn-process][aria-expanded=false]').last().click()
    await resumed.locator('button[data-process-activity][aria-expanded=false]').last().click()
    const undo = resumed.getByRole('button', { name: '撤销这次修改' }).last()
    await expect(undo).toBeEnabled()
    const identifier = resumed.locator('section[data-call-id]').filter({ has: resumed.getByRole('button', { name: '撤销这次修改' }) }).last().getByTitle(id, { exact: true })
    const footer = resumed.locator('[data-clock=end]').last()
    const usage = footer.locator('button[aria-haspopup=dialog]')
    const clock = footer.locator(':scope > span:last-child > span:last-child')
    for (const [width, height] of [[1440, 900], [1024, 700]]) {
      await app.resizeWindow(width, height)
      await captureThemes(resumed, `resume-${width}`)
      await expect(identifier).toBeVisible()
      await expect.poll(() => identifier.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element.firstChild!)
        return new Set([...range.getClientRects()].map(rect => rect.top)).size
      })).toBe(1)
      await expect(usage).toBeVisible()
      await expect(clock).toBeVisible()
      await expect.poll(async () => {
        const button = await usage.boundingBox()
        const time = await clock.boundingBox()
        return button && time && button.x + button.width <= time.x
      }).toBe(true)
    }
    await undo.click()
    await expect(prompt).toHaveValue(manual)
    await expect(cards().locator('figure img')).toHaveCount(3)
    await resumed.screenshot({ path: test.info().outputPath('undone.png') })
  }, { mediaImport: true, asyncProviders: {}, llm, patch: chineseLocale })
})
