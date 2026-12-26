/** Media written by an Agent-run program enters the canvas, and canvas media leaves as ordinary files. */
import { globSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

const importPrompt = '写脚本渲染两段 3D 镜头，放进画布给生视频节点当参考'
const exportPrompt = '把画布里的两段视频导出到 deliverables 文件夹'
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/

function textOf(block: ScriptedMessageBlock): string {
  if (block.text !== undefined) return block.text
  if (typeof block.content === 'string') return block.content
  return block.content?.map(textOf).join('') ?? ''
}

/** ID that starts the result line naming a node. */
function nodeId(result: string, title: string): string {
  const id = uuid.exec(result.split('\n').find(line => line.includes(title)) ?? '')?.[0]
  if (!id) throw new Error(`No node ID for ${title}: ${result}`)
  return id
}

/** Drive the Agent through both turns, taking every node ID from the preceding tool results. */
function scriptedAgent(render: string) {
  const failures: string[] = []
  return {
    failures,
    reply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
      const turn = blocks.findLastIndex(({ type, text }) => type === 'text' && (text?.includes(importPrompt) || text?.includes(exportPrompt)))
      if (turn < 0) return '好的'
      const results = blocks.slice(turn).filter(block => block.type === 'tool_result')
      failures.push(...results.filter(block => block.is_error).map(textOf))
      // End the turn with the tool error, so the failure page shows it instead of a missing node ID answered as HTTP 500.
      if (failures.length) return failures.join('\n')
      const texts = results.map(textOf)
      if (blocks[turn]?.text?.includes(exportPrompt)) {
        return texts.length ? '已导出' : { name: 'canvas_export_media', input: { directory: 'deliverables', kinds: ['video'] } }
      }
      const [, imported = '', added = ''] = texts
      switch (texts.length) {
        case 0: return { name: 'bash', input: { command: render, description: '渲染两段镜头' } }
        // Imported in reverse, so the exported order comes from the shot numbers.
        case 1: return { name: 'canvas_import_media', input: { files: [
          { path: 'renders/orbit-2.webm', title: 'S02 推近' }, { path: 'renders/orbit-1.webm', title: 'S01 环绕' },
        ] } }
        case 2: return { name: 'canvas_add_nodes', input: { nodes: [{
          nodeType: 'video_generation', title: '成片镜头', prompt: '延续参考镜头的运镜', model: THREE_SHOT_VIDEO_MODEL_KEY,
        }] } }
        case 3: return { name: 'canvas_connect', input: { edges: ['S01 环绕', 'S02 推近'].map(title => ({
          kind: 'media', targetSlot: 'referenceVideos', source: nodeId(imported, title), target: nodeId(added, '成片镜头'),
        })) } }
        default: return '已接为参考'
      }
    },
  }
}

test('Agent 用脚本渲染视频并导入画布作参考，再把两段视频导出到文件夹', async () => {
  const ffmpeg = process.env.HUA_FFMPEG_ROOT ?? ''
  const clip = (source: string, output: string) =>
    `LD_LIBRARY_PATH='${ffmpeg}/lib' '${ffmpeg}/bin/ffmpeg' -v error -f lavfi -i ${source}=size=320x180:rate=24:duration=2 -c:v libvpx renders/${output}`
  const agent = scriptedAgent(`mkdir -p renders && ${clip('testsrc2', 'orbit-1.webm')} && ${clip('mandelbrot', 'orbit-2.webm').replace(':duration=2', ' -t 1')}`)
  await withApp(async ({ openCanvas, page, chat, home, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await chat(importPrompt)
    const canvas = page.locator('.react-flow')
    const node = (title: string) => canvas.locator('.react-flow__node').filter({ hasText: title })
    await expect(page.getByText('已接为参考')).toBeVisible()
    expect(agent.failures).toEqual([])
    for (const title of ['S01 环绕', 'S02 推近']) {
      await expect(node(title).locator('[data-agent-origin="agent"]')).toBeVisible()
      await expect(node(title).locator('video')).toHaveJSProperty('videoWidth', 320)
    }
    await expect(canvas.locator('.react-flow__edge')).toHaveCount(2)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await page.screenshot({ path: test.info().outputPath('imported.png') })

    await page.locator('main[data-mode] aside [data-composer-input]').fill(exportPrompt)
    await page.keyboard.press('Enter')
    await expect(page.getByText('已导出', { exact: true })).toBeVisible()
    expect(agent.failures).toEqual([])
    await page.screenshot({ path: test.info().outputPath('exported.png') })

    const [manifestPath, ...others] = globSync('**/deliverables/manifest.json', { cwd: home })
    expect(others).toEqual([])
    const folder = join(home, dirname(manifestPath!))
    expect((await readdir(folder)).sort()).toEqual(['01-S01-环绕.webm', '02-S02-推近.webm', 'manifest.json'])
    const raw = await readFile(join(folder, 'manifest.json'), 'utf8')
    expect(raw).not.toContain(home)
    expect(JSON.parse(raw)).toMatchObject({ order: 'storyboard', items: [
      { title: 'S01 环绕', durationMs: 2000, dimensions: { width: 320, height: 180 } },
      { title: 'S02 推近', durationMs: 1000, dimensions: { width: 320, height: 180 } },
    ] })
    // Exports are copies of what the program rendered, and own their bytes.
    for (const [exported, rendered] of [['01-S01-环绕.webm', 'orbit-1.webm'], ['02-S02-推近.webm', 'orbit-2.webm']] as const) {
      expect(await readFile(join(folder, exported))).toEqual(await readFile(join(folder, '../renders', rendered)))
      expect((await stat(join(folder, exported))).nlink).toBe(1)
    }
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      expect(db.prepare('SELECT mime FROM media_objects').all()).toEqual([{ mime: 'video/webm' }, { mime: 'video/webm' }])
    } finally {
      db.close()
    }
  }, {
    mediaImport: true,
    asyncProviders: {},
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => agent.reply(blocks)),
  })
})
