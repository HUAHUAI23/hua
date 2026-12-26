/** 唯一助手跨程序、画布、生成和电脑操作的离线验收。 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer, type ScriptedToolCall } from './fixtures/three-shot-llm.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

type App = Parameters<Parameters<typeof withApp>[0]>[0]
type History = ReturnType<typeof collectInvocations>
type Step = ScriptedToolCall | ((history: History) => ScriptedToolCall)
test.setTimeout(150_000)

const recap = '回顾一下刚才的操作。'
const ffmpegRoot = process.env.HUA_FFMPEG_ROOT
const ffmpeg = `LD_LIBRARY_PATH='${ffmpegRoot}/lib' '${ffmpegRoot}/bin/ffmpeg' -v error`

/** 只根据本轮模型收到的工具结果前进，重启后从新的模型请求读回完整记录。 */
function scenario(prompt: string, steps: Step[], done: string) {
  let history: History = []
  let restored: History = []
  return {
    llm: ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, blocks => {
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
      return typeof step === 'function' ? step(history) : step ?? done
    }),
    async completed(app: App) {
      await expect(app.page.getByText(done, { exact: true }).first()).toBeVisible()
      expect(history).toHaveLength(steps.length)
      expect(history.every(call => call.ok && call.id && call.text)).toBe(true)
      return history
    },
    async replay(app: App) {
      const page = await app.restart()
      await app.reopenCanvas()
      await page.locator('main[data-mode] aside [data-composer-input]').fill(recap)
      await page.keyboard.press('Enter')
      await expect(page.getByText('操作记录已读回。', { exact: true })).toBeVisible()
      expect(restored).toEqual(history)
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
    calls => ({ name: 'generate_video', input: { nodeId: nodeId(calls[3].text) } }),
  ], '已提交立方体视频。')
  await withApp(async app => {
    const { page, providerReplay } = app
    await app.openCanvas()
    await app.chat(prompt)
    await app.waitForApprovalPrompt()
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await expect(page.locator('.react-flow__node video').first()).toHaveJSProperty('videoWidth', 320)
    expect(providerReplay!.videoRequests).toHaveLength(0)
    await app.approveSpend()
    const calls = await agent.completed(app)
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
