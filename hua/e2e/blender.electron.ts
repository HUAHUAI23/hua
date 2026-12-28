/** 用脚本化模型驱动桌面助手。渲染、版本更新、整图导出和顺剪都使用真实工具。 */
import { execFileSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'
import { useChinese } from './helpers/creation.ts'
import { listNodeVersions } from './helpers/versions.ts'

const first = '用 Blender 写脚本渲染两段各一秒的转台视频，S01 蓝色方块远景，S02 橙色方块特写，放到画布。'
const edit = '把第一镜也改成橙色，更新原节点，保留蓝色版。'
const exportAll = '按分镜导出整张画布，第一秒字幕「转动」，第二秒「靠近」。'
const cut = '再导出一份，保留原文件。用 FFmpeg 按清单顺剪，把成片放回画布，字幕单独交付。'
const captions = [{ startMs: 0, endMs: 1000, text: '转动' }, { startMs: 1000, endMs: 2000, text: '靠近' }]

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function bash(description: string, command: string) {
  return { name: 'bash', input: { description, command, timeoutMs: 90_000 } }
}

// 比对压缩视频包，容器时间戳和文件头可以变化。
function packets(ffmpeg: string, path: string) {
  return execFileSync(join(ffmpeg, 'bin/ffprobe'), [
    '-v', 'error', '-select_streams', 'v:0', '-show_packets', '-show_data_hash', 'sha256',
    '-show_entries', 'packet=data_hash', '-of', 'csv=p=0', path,
  ], { encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: join(ffmpeg, 'lib') } }).trim().split('\n')
}

function assistant(blender: string, ffmpeg: string, script: string) {
  const encode = `LD_LIBRARY_PATH=${quote(join(ffmpeg, 'lib'))} ${quote(join(ffmpeg, 'bin/ffmpeg'))} -v error`
  const render = (shot: string) => `(
    ${quote(blender)} -b --factory-startup -t 2 --python-exit-code 1 -P shot.py -- ${shot} > ${shot}.log 2>&1 ||
      { tail ${shot}.log; exit 1; }
    grep '^Blender .* ${shot} ' ${shot}.log && ${encode} -xerror -i ${shot}.webm -f null -
  )`
  let original = ''
  let directory = ''
  const timings: string[] = []
  function reply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
    const start = blocks.findLastIndex(b => b.type === 'text' && [first, edit, exportAll, cut].some(p => b.text?.includes(p)))
    if (start < 0) return '好的'
    const prompt = blocks[start].text!
    const calls = collectInvocations(blocks.slice(start))
    const last = calls.at(-1)
    const result = last?.text ?? ''
    if (last && !last.ok) return `工具失败：${result}`
    if (last?.name === 'bash') {
      if (/\[(exit code:|timed out|still running|signal)/.test(result)) return `工具失败：${result}`
      if (prompt.includes(first) || prompt.includes(edit)) {
        const renders = result.match(/^Blender [\d.]+ (?:blue|close|orange) [\d.]+s$/gm)
        if (!renders) return `工具失败：未取得渲染耗时。${result}`
        timings.push(...renders)
      }
    }
    if (prompt.includes(first)) {
      switch (calls.length) {
        case 0: return { name: 'skill', input: { name: 'director-finish' } }
        case 1: return { name: 'write', input: { file_path: 'shot.py', content: script } }
        case 2: return bash('渲染远景和特写', `${render('blue')} && ${render('close')}`)
        case 3:
          // 逆序导入，让分镜顺序和创建顺序不同。
          return { name: 'canvas_import_media', input: { files: [
            { path: 'close.webm', title: 'S02 特写' }, { path: 'blue.webm', title: 'S01 远景' },
          ] } }
        default:
          original = /^([\da-f-]{36}) .*S01 远景/m.exec(result)?.[1] ?? ''
          return original ? '已导入蓝色远景和橙色特写。' : '工具失败：未取得远景节点。'
      }
    }
    if (prompt.includes(edit)) {
      switch (calls.length) {
        case 0: return { name: 'canvas_read', input: {} }
        case 1: return bash('重新渲染橙色远景', render('orange'))
        case 2:
          return { name: 'canvas_import_media', input: { files: [{ path: 'orange.webm', nodeId: original }] } }
        default: return result.includes(original) ? '远景已更新，蓝色版仍在原节点。' : '工具失败：更新目标不符。'
      }
    }
    switch (calls.length) {
      case 0: return { name: 'list_canvases', input: {} }
      case 1: {
        const canvases: { title: string; current: boolean }[] = JSON.parse(result)
        const title = canvases.find(canvas => canvas.current)?.title
        if (!title || !/^未命名画布 \d+$/.test(title)) return '工具失败：找不到当前画布。'
        return bash('为本次导出新建目录', `set -e
base=${quote('导出/' + title)}
dir="$base"
n=1
while [ -e "$dir" ] || [ -L "$dir" ]; do n=$((n+1)); dir="$base ($n)"; done
mkdir -p 导出 && mkdir "$dir" && echo "$dir"`)
      }
      case 2:
        directory = result.split('\n')[0].trim()
        return { name: 'canvas_export_media', input: { directory, captions } }
      case 3:
        if (prompt.includes(exportAll)) return '已按分镜导出两镜、清单和字幕。'
        return bash('按清单顺剪并验证成片', `cd ${quote(directory)} &&
node -e "for (const clip of require('./manifest.json').items) console.log('file ' + clip.fileName)" > clips.txt &&
${encode} -f concat -safe 0 -i clips.txt -c copy ../../final.webm &&
${encode} -xerror -i ../../final.webm -f null -`)
      case 4: return { name: 'canvas_import_media', input: { files: [{ path: 'final.webm', title: '转台成片' }] } }
      default: return `成片已导回画布，字幕在${directory}/subtitles.srt。`
    }
  }
  return { reply, timings, nodeId: () => original }
}

test('Blender 重渲染更新原节点，整张画布顺剪后导回成片', async () => {
  const blender = process.env.HUA_BLENDER
  test.skip(!blender, '设置 HUA_BLENDER 指向本地 Blender 可执行文件')
  test.setTimeout(240_000)
  const ffmpeg = process.env.HUA_FFMPEG_ROOT!
  const agent = assistant(blender!, ffmpeg, await readFile(new URL('./fixtures/turntable.py', import.meta.url), 'utf8'))
  await withApp(async ({ openCanvas, chat, page, resizeWindow, home }) => {
    await resizeWindow(1440, 900)
    await useChinese(page)
    await openCanvas()
    const nodes = page.locator('.react-flow__node')
    const wide = nodes.filter({ hasText: 'S01 远景' })
    const capture = async (name: string) => {
      await page.getByRole('button', { name: '适应视图', exact: true }).click()
      await page.screenshot({ path: test.info().outputPath(name + '.png') })
    }
    const turn = async (prompt: string, done: string) => {
      await chat(prompt)
      const reply = page.getByText(done, { exact: true }).or(page.getByText(/^工具失败：/))
      await expect(reply).toBeVisible({ timeout: 100_000 })
      expect(await reply.textContent()).toBe(done)
    }
    await turn(first, '已导入蓝色远景和橙色特写。')
    await expect(nodes).toHaveCount(2)
    await expect(wide.locator('video')).toHaveJSProperty('videoWidth', 384)
    await capture('blue')
    await turn(edit, '远景已更新，蓝色版仍在原节点。')
    await expect(nodes).toHaveCount(2)
    await expect(listNodeVersions(wide)).toHaveCount(2)
    await expect(listNodeVersions(wide).first()).toHaveAttribute('aria-pressed', 'true')
    const thumbs = listNodeVersions(wide).locator('img')
    await expect.poll(() => thumbs.evaluateAll(images => images.filter(image => image instanceof HTMLImageElement && image.naturalWidth > 0).length)).toBe(2)
    await capture('orange')
    expect(agent.timings).toHaveLength(3)
    console.log(agent.timings.join('\n'))
    await turn(exportAll, '已按分镜导出两镜、清单和字幕。')
    const [path] = globSync('**/导出/*/manifest.json', { cwd: home })
    const folder = dirname(join(home, path!))
    expect(folder).toMatch(/导出\/未命名画布 1$/)
    const original = await readFile(join(folder, 'manifest.json'), 'utf8')
    await turn(cut, '成片已导回画布，字幕在导出/未命名画布 1 (2)/subtitles.srt。')
    await expect(nodes).toHaveCount(3)
    await expect(nodes.filter({ hasText: '转台成片' }).locator('video')).toHaveJSProperty('duration', 2)
    await capture('final')
    expect(await readFile(join(folder, 'manifest.json'), 'utf8')).toBe(original)
    const workspace = dirname(dirname(folder))
    const video = (name: string) => packets(ffmpeg, join(workspace, name + '.webm'))
    const expected = [...video('orange'), ...video('close')]
    expect(expected).toHaveLength(24)
    expect(new Set(expected).size).toBeGreaterThan(2)
    expect(video('final')).toEqual(expected)
    for (const dir of [folder, folder + ' (2)']) {
      expect(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))).toMatchObject({
        order: 'storyboard', subtitleFile: 'subtitles.srt', items: [
          { title: 'S01 远景', nodeId: agent.nodeId(), durationMs: 1000 },
          { title: 'S02 特写', durationMs: 1000 },
        ],
      })
      expect(await readFile(join(dir, 'subtitles.srt'), 'utf8')).toBe(
        '1\r\n00:00:00,000 --> 00:00:01,000\r\n转动\r\n\r\n2\r\n00:00:01,000 --> 00:00:02,000\r\n靠近\r\n\r\n')
      for (const [file, source] of [['01-S01-远景.webm', 'orange.webm'], ['02-S02-特写.webm', 'close.webm']]) {
        expect(await readFile(join(dir, file))).toEqual(await readFile(join(dir, '../..', source)))
      }
    }
  }, {
    mediaImport: true, asyncProviders: {},
    llm: ({ apiKey }) => createScriptedLlmServer({ apiKey }, agent.reply),
  })
})
