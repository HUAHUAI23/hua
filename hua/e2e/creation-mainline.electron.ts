/** 按新工作区模型走查助手协作与手动画布，核对任务恢复、导出文件与用户可见文案。 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Locator, type Page } from 'playwright/test'
import { waitForEditorLayout, withApp } from './fixtures.ts'
import {
  collectInvocations,
  createScriptedLlmServer,
  type ScriptedLlmReply,
  type ScriptedMessageBlock,
} from './fixtures/three-shot-llm.ts'
import { MOCK_PNG_BASE64 } from './fixtures/three-shot-media.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'
import { openFirstSession, sendMessage, useChinese } from './helpers/creation.ts'
import { expectDecoded } from './helpers/media.ts'
import { expandSidebar } from './helpers/sidebar.ts'

// 导出用的 zenity 替身也会触发 Linux 原生目录选择器，走查需在页面内选择工作区。
const BROWSE_WORKSPACES = `- id: directory-picker
  config:
    browseOnly: true
`

const EPISODE_INSTRUCTION = '按故事梗概写出本集完整剧本，保留人物、场景与情绪推进。'
const EPISODE_SCRIPTS = [
  '第一集 雾港来信\n夜雨笼罩石砌灯塔。穿黄色雨衣的守塔人林岚走上栈桥，在缆桩旁拾起一封火漆未拆的旧信。',
  '第二集 灯塔孤舟\n林岚回到灯塔顶层，在煤油灯下展开信纸，抬头望见浓雾深处亮起两盏摇晃的船灯。',
  '第三集 破雾靠岸\n晨雾渐散，木船缓缓靠上栈桥，林岚提灯走下石阶迎接远道而来的来客。',
] as const

const INTERNAL_LEAK_PATTERN =
  /\b(deepseek|generate_image|generate_video|split_text_to_canvases|canvas_add_nodes|canvas_export_media|export_cut_materials|compose_final_cut|playbook_run|compile_shots|documentId|canvasId|projectId|mediaObjectId|scriptId|candidateRunId|PlanGraph|Y\.Doc|char_[a-z0-9_]+|scene_[a-z0-9_]+|prop_[a-z0-9_]+|sh_[a-z0-9_]+|cgt-e2e-\d+)\b|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/iu

const MODEL_KEY_PATTERN = /\b(?:image|video)\/[\w.-]+\/|\bdoubao[-_\s]+seedance[-_\s]+2[-_\s]+0[-_\s]+260128\b/iu

const CANVAS_EPISODE_ENTRY_PATTERN = /管理分集|分集管理|新建分集|添加分集|本集资产|分镜视频分区/u

async function expectCleanUserCopy(page: Page, stepLabel: string): Promise<void> {
  let visibleText = await page.locator('body').innerText()
  expect(visibleText, `步骤「${stepLabel}」出现了内部名词或英文编号`).not.toMatch(INTERNAL_LEAK_PATTERN)
  expect(visibleText, `步骤「${stepLabel}」出现了模型编号`).not.toMatch(MODEL_KEY_PATTERN)
  if (await page.locator('[data-canvas-surface="true"]').isVisible()) {
    expect(visibleText, `画布步骤「${stepLabel}」出现了分集管理入口`).not.toMatch(CANVAS_EPISODE_ENTRY_PATTERN)
  }
}

async function captureWalkthroughStep(
  page: Page,
  name: string,
  options: { readonly dark?: boolean } = {},
): Promise<void> {
  await expectCleanUserCopy(page, name)
  await page.mouse.move(1, 1)
  await page.evaluate(async () => {
    await Promise.all(
      Array.from(document.images)
        .filter(img => !img.complete && img.checkVisibility() && img.getBoundingClientRect().bottom > 0 && img.getBoundingClientRect().top < innerHeight)
        .map(img => img.decode().catch(() => undefined)),
    )
  })
  const schemes = options.dark ? (['light', 'dark'] as const) : (['light'] as const)
  for (const colorScheme of schemes) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('body')).toHaveCSS(
      'background-color',
      colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)',
    )
    const fileName = `${name}-${colorScheme}.png`
    const outPath = test.info().outputPath(fileName)
    await page.screenshot({ animations: 'disabled', path: outPath })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

function createSineWave(outputPath: string, durationSeconds = 4): void {
  const root = process.env.HUA_FFMPEG_ROOT
  if (!root) throw new Error('缺少 HUA_FFMPEG_ROOT')
  execFileSync(
    join(root, 'bin/ffmpeg'),
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${String(durationSeconds)}`, outputPath],
    { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } },
  )
}

async function expectEditingMaterials(dir: string, nodeIds: readonly (string | null)[], gain: number) {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as {
    readonly items: readonly { fileName: string; nodeId?: string; role: string; bytes: number }[]
  }
  expect(manifest).toMatchObject({
    canvasId: expect.any(String), deliveryKind: 'materials_bundle', subtitleFile: 'subtitles.srt', jianyingExtensionConnected: false,
    items: [{ role: 'clip', nodeId: nodeIds[0] }, { role: 'clip', nodeId: nodeIds[1] }, { role: 'track', gain }],
  })
  for (const [index, item] of manifest.items.entries()) {
    expect(item.fileName.startsWith(`0${String(index + 1)}-`)).toBe(true)
    expect(await readFile(join(dir, item.fileName))).toHaveLength(item.bytes)
  }
  return readFile(join(dir, 'subtitles.srt'), 'utf8')
}

function expectMovie(filePath: string): void {
  const root = process.env.HUA_FFMPEG_ROOT
  if (!root) throw new Error('缺少 HUA_FFMPEG_ROOT')
  const raw = execFileSync(
    join(root, 'bin/ffprobe'),
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', filePath],
    { encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } },
  )
  const parsed = JSON.parse(raw) as {
    readonly format: { readonly duration: string }
    readonly streams: readonly { readonly codec_type: string }[]
  }
  expect(Number(parsed.format.duration)).toBeCloseTo(4, 1)
  expect(parsed.streams.map(stream => stream.codec_type)).toEqual(expect.arrayContaining(['video', 'audio']))
  // 两段样片为蓝色和反色，取各自中点的中央色块，避开字幕和播放器边缘。
  const colors = execFileSync(join(root, 'bin/ffmpeg'), [
    '-v', 'error', '-i', filePath, '-vf', 'fps=1/2,crop=64:64,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
  ], { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
  expect(colors).toHaveLength(6)
  expect(colors[2]).toBeGreaterThan(colors[0]!)
  expect(colors[5]).toBeLessThan(colors[3]!)
}

async function switchWorkspaceByPicker(page: Page, folderName: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+o')
  const picker = page.getByRole('dialog')
  await picker.getByText(folderName, { exact: true }).click()
  await picker.getByRole('button', { name: new RegExp(`^(Open|打开) ${folderName}$`, 'u') }).click()
}

async function openGlobalPanel(page: Page, name: RegExp): Promise<void> {
  await expandSidebar(page)
  await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u })
    .getByRole('button', { name }).click()
}

async function openCanvasGallery(page: Page): Promise<void> {
  const backButton = page.getByRole('button', { name: /^(Your canvases|你的画布)$/u })
  const galleryNewButton = page.getByRole('list').getByRole('button', { name: /^(New canvas|新建画布)$/u })
  if (!await backButton.isVisible() && !await galleryNewButton.isVisible()) {
    await openGlobalPanel(page, /^(Canvas|画布)$/u)
  }
  await expect(backButton.or(galleryNewButton).first()).toBeVisible()
  if (await backButton.isVisible()) {
    await backButton.click()
  }
  await expect(galleryNewButton).toBeVisible()
  await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(0)
}

async function openNamedCanvas(page: Page, title: RegExp, allowAllWorkspaces = false): Promise<void> {
  await openCanvasGallery(page)
  if (allowAllWorkspaces && !await page.getByRole('list').getByTitle(title).isVisible()) {
    await page.getByRole('button', { name: /Filter by workspace|按工作区筛选/u }).click()
    await page.getByRole('menuitem', { name: /^(All workspaces|全部工作区)$/u }).click()
  }
  await page.getByRole('list').getByTitle(title).click()
  await waitForEditorLayout(page, title)
}

async function authorThreeEpisodeWork(page: Page, methodName: string, workTitle: string, storySummary: string): Promise<void> {
  await openGlobalPanel(page, /^(Writing|文字创作)$/u)
  await page.getByTestId('playbooks-tab-methods').click()
  await page.getByRole('button', { name: /^(New method|新建方法)$/u }).click()
  const editor = page.getByRole('dialog', { name: /^(Writing method|写作方法)$/u })
  await editor.getByLabel(/^(Method name|方法名称)$/u).fill(methodName)
  await editor.getByRole('button', { name: /^(Add stage|添加阶段)$/u }).click()
  const stageGuide = page.getByRole('dialog', { name: /^(Choose a starting point|选择阶段起点)$/u })
  await stageGuide.getByLabel(/^(Stage title|阶段标题)$/u).fill('分集剧本')
  await stageGuide.getByRole('checkbox').check()
  await stageGuide.getByRole('button', { name: /^(Choose the first step|选择第一步用途)$/u }).click()
  const stepGuide = page.getByRole('dialog', { name: /^(What should this step do\?|这一步要做什么？)$/u })
  await stepGuide.getByRole('button', { name: /^(Free writing|自由创作)$/u }).click()
  await stepGuide.getByLabel(/^(Step title|步骤标题)$/u).fill('剧本')
  await stepGuide.getByRole('textbox', { name: /Writing instructions|写作指导/u }).fill(EPISODE_INSTRUCTION)
  await stepGuide.getByRole('button', { name: /^(Add stage|添加阶段)$/u }).click()
  await editor.getByRole('button', { name: /^(Save method|保存方法)$/u }).click()
  await page.getByTestId('method-use-to-create').click()

  const form = page.getByTestId('create-script-modal')
  await form.getByTestId('create-script-title').fill(workTitle)
  await form.getByTestId('create-script-story').fill(storySummary)
  await form.getByRole('button', { name: /^(Create work|新建作品)$/u }).click()
  await expect(page.getByTestId('script-detail-title')).toHaveText(workTitle)

  const detail = page.getByTestId('playbook-script-detail')
  const primary = (pattern: RegExp) => detail.getByTestId('writing-primary').and(page.getByRole('button', { name: pattern }))
  const manuscript = detail.getByTestId('manuscript-panel')

  // 打开作品后会话输入框会自动取得焦点，等它完成再填集数。
  await expect(detail.getByTestId('playbooks-conversation-pane').getByRole('textbox')).toBeFocused()
  const total = detail.getByRole('textbox', { name: /^(Total episodes|总集数)$/u })
  await total.fill('3')
  await expect(total).toHaveValue('3')
  await primary(/^(Confirm and continue|确认并进入分集)$/u).click()
  const episode = detail.getByTestId('writing-episode')
  await expect(episode).toHaveAttribute('data-value', '1')
  await episode.click()
  await expect(page.getByRole('menuitem', { name: /^(Ep |第 )\d+/u })).toHaveCount(3)
  await page.keyboard.press('Escape')
  await primary(/^(Start writing: |开始写作：)剧本$/u).click()
  await expect(manuscript).toContainText('第一集 雾港来信')
  await primary(/^(Confirm and write: |确认并继续：)/u).click()
  await expect(episode).toHaveAttribute('data-value', '2')
  await expect(manuscript).toContainText('第二集 灯塔孤舟')
  await primary(/^(Confirm and write: |确认并继续：)/u).click()
  await expect(episode).toHaveAttribute('data-value', '3')
  await expect(manuscript).toContainText('第三集 破雾靠岸')
  await primary(/^(Confirm and finish|确认，完成)/u).click()
  await expect(manuscript).toContainText(/Adopted|已采用/u)
}

function parseAddedNodeIds(toolResultText: string): readonly string[] {
  return [...toolResultText.matchAll(/^(\S+)\s+\[(?:image_generation|video_generation|text|local_upload)\]/gmu)]
    .map(match => match[1]!)
}

function isSystemContextBlock(block: ScriptedMessageBlock): boolean {
  if (block.type !== 'text' || typeof block.text !== 'string') return false
  return block.text.startsWith('Canvas changes since the last facts update:')
    || block.text.startsWith('Canvas overview:')
    || block.text.startsWith('文字创作工作区（以下 JSON')
}

function handoffSource(request: string, episode: number) {
  const id = /作品编号：([\da-f-]{36})/u.exec(request)?.[1]
  const draft = [...request.matchAll(/第 (\d+) 集（v(\d+)，documentId ([\da-f-]{36})）/gu)]
    .find(match => Number(match[1]) === episode)
  if (!id || !draft || !request.includes('split_text_to_canvases')) throw new Error('交接消息缺少作品或定稿引用')
  return { kind: 'work', id, documentId: draft[3], version: Number(draft[2]) }
}

async function panePoint(page: Page, x: number, y: number): Promise<{ readonly x: number; readonly y: number }> {
  const box = await page.locator('.react-flow__pane').boundingBox()
  if (!box) throw new Error('画布视口未显示')
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

async function clearCanvasSelection(page: Page): Promise<void> {
  const point = await panePoint(page, 0.03, 0.9)
  await page.mouse.click(point.x, point.y)
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
}

async function dragHandleOntoNode(page: Page, source: Locator, target: Locator): Promise<void> {
  const sourceBox = await source.boundingBox()
  if (!sourceBox) throw new Error('源节点不可见')
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  const handleBox = await source.locator('[data-handle-id="output"]').boundingBox()
  if (!handleBox) throw new Error('源节点输出连接点不可见')
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await page.mouse.down()
  const box = await target.boundingBox()
  if (!box) throw new Error('目标节点不可见')
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.35, { steps: 12 })
  await page.mouse.up()
}

test('删集后发送旧交接要求，原定稿失效时说明原因，不改用前移的同版定稿', async () => {
  const notice = '原第 1 集定稿已变更，无法按原要求制作，请重新选择定稿。'
  let writeCount = 0
  const attempts: ReturnType<typeof handoffSource>[] = []
  await withApp(async app => {
    const { page } = app
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await openFirstSession(page)
    await authorThreeEpisodeWork(page, '独立短剧', '旧稿交接', '林岚在雾港灯塔收到一封信。')
    await page.getByRole('button', { name: '交给助手制作' }).click()
    const dialog = page.getByTestId('handoff-dialog')
    await expect(dialog.getByText('已采用 v1', { exact: true })).toHaveCount(3)
    const boxes = dialog.getByRole('checkbox')
    await boxes.first().check()
    await boxes.nth(1).uncheck()
    await boxes.last().uncheck()
    await dialog.getByRole('button', { name: '填入对话' }).click()
    const input = page.locator('[data-ordinary=true] [data-composer-input]')
    await expect(input).toContainText('第 1 集（v1）')
    await expect(input).not.toContainText(INTERNAL_LEAK_PATTERN)
    const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
    const original = db.prepare(`SELECT 'work' AS kind, script_id AS id, document_id AS documentId, version
      FROM script_checkpoints WHERE episode_no = 1 ORDER BY rowid DESC LIMIT 1`).get()
    db.close()
    expect(original).toBeTruthy()

    const rowKey = await page.locator('[data-row-key^="session:"][aria-selected=true]').getAttribute('data-row-key')
    await openGlobalPanel(page, /^(Writing|文字创作)$/u)
    await page.getByRole('button', { name: '管理分集' }).click()
    const manager = page.getByTestId('manage-episodes')
    await expect(page.getByRole('dialog').filter({ has: manager })).toHaveCSS('width', '960px')
    const remove = manager.getByRole('button', { name: '删除', exact: true })
    await remove.first().click()
    const confirmation = page.getByTestId('confirm-delete')
    await expect(page.getByRole('dialog').filter({ has: confirmation })).toHaveCSS('width', '440px')
    await confirmation.getByRole('button', { name: '删除', exact: true }).click()
    await expect(remove).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.getByTestId('writing-episode').click()
    await page.getByRole('menuitem', { name: /^第 1 集/u }).click()
    const manuscript = page.getByTestId('manuscript-panel')
    await expect(manuscript).toContainText('第二集 灯塔孤舟')
    await expect(manuscript).toContainText('已采用 v1')
    await expandSidebar(page)
    await page.locator(`[data-row-key="${rowKey}"]`).click()
    await expect(input).toContainText('第 1 集（v1）')
    await input.press('Enter')
    await expect(page.getByText(notice, { exact: true })).toBeVisible()
    expect(attempts).toEqual([original])
    await expect(page.getByRole('button', { name: '打开第 1 集' })).toHaveCount(0)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) => {
      if (blocks.some(block => block.text?.includes(EPISODE_INSTRUCTION))) return EPISODE_SCRIPTS[writeCount++] ?? options.defaultReply
      const start = blocks.findLastIndex(block => block.text?.includes('请制作《旧稿交接》'))
      if (start < 0 || !tools.length) return options.defaultReply
      const calls = collectInvocations(blocks.slice(start))
      if (!calls.length) {
        const source = handoffSource(blocks[start].text ?? '', 1)
        attempts.push(source)
        return { name: 'split_text_to_canvases', input: { source, parts: [{ title: '第 1 集', start: 1 }] } }
      }
      const [result] = calls
      return result?.failed && result.text.includes('定稿已经变更') ? notice : '未按原定稿拒绝交接。'
    }),
  })
})

test('按新工作区模型走通助手协作创作主线，中途重启后任务、画布与会话接续', async () => {
  test.setTimeout(300_000)

  const promptStoryboard = '请阅读第 2 集剧本，沿用本工作区已有的林岚和雾港灯塔写出两镜分镜，并生成第一镜首帧图片。'
  const promptVideos = '按分镜建立两段视频，第一镜用刚生成的首帧，第二镜接续第一镜尾帧，开始生成。'
  const promptCompose = '把工作区的海浪配乐.wav 导入做配乐，加上两句字幕（0 到 2 秒「灯塔窗前展开旧信」，2 到 4 秒「浓雾深处亮起船灯」），合成成片。'
  const promptExport = '把刚合成的成片和剪映草稿都导出到工作区。'
  const promptNewFilm = '《星际温室》第一场 太空站花房。植物学家周野在失重舱里修剪发光兰花。'
  const promptAgreeWorkspace = '好，新建一个工作区'
  const newFilmReminder = '当前工作区已有《雾港灯塔》，这看起来是另一部新片子，要不要新建一个工作区？'

  let writeCount = 0
  const sources: ReturnType<typeof handoffSource>[] = []
  let imageNodeId = ''
  const exportReply = '已导出成片和剪辑素材包，含编号镜头、配乐、清单和字幕。未接入剪映扩展，未创建草稿。接入步骤见使用手册「插件与技能 → 技能与 MCP」。'
  let video1NodeId = ''
  let video2NodeId = ''
  let composeTaskId = ''
  let video2Polling = false
  let video2GateArmed = false
  const video2Gate = Promise.withResolvers<void>()

  const captions = [
    { startMs: 0, endMs: 2000, text: '灯塔窗前展开旧信' },
    { startMs: 2000, endMs: 4000, text: '浓雾深处亮起船灯' },
  ]

  function respond(blocks: readonly ScriptedMessageBlock[], tools: readonly string[]): ScriptedLlmReply {
    const joined = blocks.map(block => block.text ?? '').join('\n')
    if (joined.includes(EPISODE_INSTRUCTION)) {
      const draft = EPISODE_SCRIPTS[writeCount] ?? EPISODE_SCRIPTS[2]
      writeCount += 1
      return draft
    }
    if (tools.length === 0) return '雾港灯塔创作'

    if (joined.includes('由程序逐字转交') && joined.includes('星际温室')) {
      return '已在独立工作区「星际温室」收到新片剧本，随时可以开始制作。'
    }

    const turnMarkers = [
      promptAgreeWorkspace,
      promptNewFilm,
      promptExport,
      promptCompose,
      promptVideos,
      promptStoryboard,
      '请从剧本中提取角色、场景和道具',
      '请制作《雾港灯塔》',
    ]
    const turnStart = blocks.findLastIndex(block =>
      block.type === 'text' && !isSystemContextBlock(block) && turnMarkers.some(marker => block.text?.includes(marker)),
    )
    if (turnStart < 0) return '好的。'

    const turnRequest = blocks[turnStart]?.text ?? ''
    const all = collectInvocations(blocks.slice(turnStart))
    const calls = all.filter(call => call.name !== 'canvas_set_default')
    const failed = all.find(call => call.failed)
    if (failed) return `工具调用失败：${failed.name} ${failed.text}`
    if (!all.length && (turnRequest.includes(promptStoryboard) || turnRequest.includes(promptVideos))) {
      const video = turnRequest.includes(promptVideos)
      return { name: 'canvas_set_default', input: { kind: video ? 'video' : 'image', model: video ? THREE_SHOT_VIDEO_MODEL_KEY : 'image/openai/gpt-image-1' } }
    }

    // 1) 文字创作定稿按集拆成三张画布
    if (turnRequest.includes('请制作《雾港灯塔》')) {
      if (calls.length < 3) {
        const targetEpisode = calls.length + 1
        sources.push(handoffSource(turnRequest, targetEpisode))
        return {
          name: 'split_text_to_canvases',
          input: {
            source: handoffSource(turnRequest, targetEpisode),
            parts: [{ title: `第 ${String(targetEpisode)} 集`, start: 1 }],
          },
        }
      }
      return '已按集拆成三张画布：第 1 集、第 2 集、第 3 集。'
    }

    // 2) 第一集提取角色和场景
    if (turnRequest.includes('请从剧本中提取角色、场景和道具')) {
      if (calls.length === 0) return { name: 'canvas_read', input: {} }
      if (calls.length === 1) {
        return {
          name: 'create_asset',
          input: { type: 'character', name: '林岚', description: '身穿黄色雨衣的雾港灯塔守夜人' },
        }
      }
      if (calls.length === 2) {
        return {
          name: 'create_asset',
          input: { type: 'scene', name: '雾港灯塔', description: '夜雨浓雾中的石砌灯塔与木质栈桥' },
        }
      }
      return '已从第一集提取角色「林岚」与场景「雾港灯塔」，本工作区各集均可共用。'
    }

    // 3) 第二集沿用已有角色、写分镜并生成首帧图片
    if (turnRequest.includes(promptStoryboard)) {
      if (calls.length === 0) return { name: 'canvas_read', input: {} }
      const ep2NodeId = /"id":"([^"]+)"/u.exec(calls[0]?.text ?? '')?.[1]
      if (!ep2NodeId) return '没有读到第 2 集文本节点。'
      if (calls.length === 1) return { name: 'canvas_read', input: { depth: 'full', nodeIds: [ep2NodeId] } }
      if (!calls[1]?.text.includes('灯塔孤舟')) return '第 2 集正文不匹配。'
      if (calls.length === 2) return { name: 'asset_list', input: {} }
      if (!calls[2]?.text.includes('@林岚') || !calls[2]?.text.includes('@雾港灯塔')) {
        return '工作区缺少第一集的角色或场景。'
      }
      if (calls.length === 3) {
        return {
          name: 'doc_create',
          input: {
            kind: 'storyboard',
            title: '第 2 集分镜',
            content: [
              '#shot 1 [sh_read] - 灯塔读信',
              'duration: 5s',
              '---',
              '@林岚 在 @雾港灯塔 顶层煤油灯下展开旧信。',
              '#shot 2 [sh_boat] - 望向孤舟',
              'duration: 5s',
              '---',
              '@林岚 抬头望向 @雾港灯塔 窗外浓雾深处亮起的船灯。',
            ].join('\n'),
          },
        }
      }
      if (calls.length === 4) {
        return {
          name: 'canvas_add_nodes',
          input: {
            nodes: [{
              nodeType: 'image_generation',
              title: '第一镜首帧',
              model: 'image/openai/gpt-image-1',
              prompt: '@林岚 在 @雾港灯塔 顶层煤油灯下展开旧信，暖光映亮雨夜窗玻璃。',
            }],
          },
        }
      }
      if (calls.length === 5) {
        const [createdId] = parseAddedNodeIds(calls[4]?.text ?? '')
        if (!createdId) return '未取得首帧图片节点。'
        imageNodeId = createdId
        return { name: 'generate_image', input: { nodeId: imageNodeId } }
      }
      const genCall = calls[5]
      if (genCall && !genCall.text.includes('[succeeded]')) {
        const taskId = /(gen[-_a-z0-9]+|[\da-f-]{36})/iu.exec(genCall.text)?.[1]
        const checks = calls.filter(call => call.name === 'check_task')
        const done = checks.some(call => call.text.includes('succeeded'))
        if (!done && taskId) return { name: 'check_task', input: { taskId } }
      }
      return '已沿用角色林岚和场景雾港灯塔写出两镜分镜，并生成第一镜首帧图片。'
    }

    // 4) 第二集生视频与尾帧接续（跨应用重启恢复）
    if (turnRequest.includes(promptVideos)) {
      if (calls.length === 0) {
        return {
          name: 'canvas_add_nodes',
          input: {
            nodes: [
              {
                nodeType: 'video_generation',
                title: '第一镜视频',
                model: THREE_SHOT_VIDEO_MODEL_KEY,
                prompt: '@林岚 在 @雾港灯塔 煤油灯下展开旧信。',
              },
              {
                nodeType: 'video_generation',
                title: '第二镜视频',
                model: THREE_SHOT_VIDEO_MODEL_KEY,
                prompt: '@林岚 望向窗外浓雾深处亮起的两盏船灯。',
              },
            ],
          },
        }
      }
      if (calls.length === 1) {
        const matches = parseAddedNodeIds(calls[0]?.text ?? '')
        if (matches.length < 2 || !imageNodeId) return '视频节点创建不完整。'
        video1NodeId = matches[0]!
        video2NodeId = matches[1]!
        return {
          name: 'canvas_connect',
          input: {
            edges: [
              { kind: 'media', source: imageNodeId, target: video1NodeId, targetSlot: 'firstFrame' },
              { kind: 'continuation', source: video1NodeId, target: video2NodeId },
            ],
          },
        }
      }
      const turnSlice = blocks.slice(turnStart)
      const videoCalls = collectInvocations(turnSlice).filter(call => call.name === 'generate_video')
      if (videoCalls.length === 0) {
        return { name: 'generate_video', input: { nodeId: video1NodeId } }
      }
      const firstDone = videoCalls[0]!.text.includes('[succeeded]')
        || turnSlice.slice((videoCalls[0]!.resultIndex ?? videoCalls[0]!.index) + 1)
          .some(block => block.text?.includes('生成成功。媒体 ID：'))
      if (videoCalls.length === 1) {
        return firstDone ? { name: 'generate_video', input: { nodeId: video2NodeId } } : '第一镜视频正在生成中。'
      }
      const secondDone = videoCalls[1]!.text.includes('[succeeded]')
        || turnSlice.slice((videoCalls[1]!.resultIndex ?? videoCalls[1]!.index) + 1)
          .some(block => block.text?.includes('生成成功。媒体 ID：'))
      return secondDone ? '两段视频已全部生成完成，第二镜已接续第一镜尾帧。' : '第二镜视频正在生成中。'
    }

    // 5) 合成成片（含配乐与字幕）
    if (turnRequest.includes(promptCompose)) {
      if (calls.length === 0) {
        return { name: 'canvas_import_media', input: { files: [{ path: '海浪配乐.wav', title: '海浪配乐' }] } }
      }
      if (calls.length === 1) {
        return { name: 'read_cut', input: { fromCanvas: true } }
      }
      if (calls.length === 2) {
        const audioMediaId = /mediaId (\S+)/u.exec(calls[0]?.text ?? '')?.[1]
        const { draft, shots } = JSON.parse(calls[1]?.text ?? '{}') as {
          readonly shots: readonly { nodeId: string; mediaId: string }[]
          readonly draft: { readonly clips: readonly Record<string, unknown>[]; readonly output: Record<string, unknown> }
        }
        if (!audioMediaId || !draft?.clips?.length) return '缺少配乐或视频片段。'
        expect(shots.map(shot => shot.nodeId)).toEqual([video1NodeId, video2NodeId])
        return {
          name: 'compose_final_cut',
          input: {
            fromCanvas: true,
            edl: {
              ...draft,
              tracks: [{ mediaId: audioMediaId, inMs: 0, outMs: 4000, atMs: 0, gain: 0.65 }],
              captions,
            },
          },
        }
      }
      const taskMatch = /^(\S+)\s+\[/u.exec(calls[2]?.text ?? '')?.[1]
      if (taskMatch) composeTaskId = taskMatch
      return '成片已加入海浪配乐和两句字幕并完成合成。'
    }

    // 6) 导出成片与剪映素材包
    if (turnRequest.includes(promptExport)) {
      if (!composeTaskId) return '找不到已完成的成片任务。'
      if (calls.length === 0) {
        return { name: 'export_movie', input: { taskId: composeTaskId, directory: '导出/成片' } }
      }
      if (calls.length === 1) {
        return {
          name: 'export_cut_materials',
          input: { directory: '导出/第 2 集-剪映素材', taskId: composeTaskId },
        }
      }
      expect(calls[1]?.text).toContain('未接入剪映扩展')
      expect(calls[1]?.text).toContain('使用手册')
      return exportReply
    }

    // 7) 开始新片子时提醒新建工作区
    if (turnRequest.includes(promptNewFilm) || turnRequest.includes(promptAgreeWorkspace)) {
      if (!tools.includes('create_workspace')) return '当前会话缺少新建工作区工具。'
      const readCall = calls.find(call => call.name === 'read_workspace')
      if (!readCall) return { name: 'read_workspace', input: {} }
      if (!readCall.ok || !readCall.text.includes('雾港灯塔') || !readCall.text.includes('"keepHere":false')) {
        return `工作区检查结果异常：${readCall.text}`
      }
      if (!turnRequest.includes(promptAgreeWorkspace)) return newFilmReminder
      const createCall = calls.find(call => call.name === 'create_workspace')
      if (!createCall) {
        return {
          name: 'create_workspace',
          input: { title: '星际温室', messages: [promptNewFilm.slice(0, 18)] },
        }
      }
      return '新工作区已建好，请在左侧打开「星际温室」。'
    }

    return '好的。'
  }

  await withApp(async app => {
    try {
      await app.resizeWindow(1440, 900)
      await useChinese(app.page)
      await openFirstSession(app.page)
      await expect(app.page.getByText('今天想创作什么？')).toBeVisible()
      await captureWalkthroughStep(app.page, '01-home', { dark: true })

      // 新建工作区「雾港灯塔」
      const wsDir = join(app.home, '雾港灯塔')
      await mkdir(wsDir, { recursive: true })
      // 在文字创作写出带三集的剧本
      await authorThreeEpisodeWork(
        app.page,
        '三集短片',
        '雾港灯塔',
        '第一集林岚在雾港栈桥拾起旧信；第二集林岚在灯塔顶层读信望见孤舟；第三集木船破雾靠岸。',
      )
      await captureWalkthroughStep(app.page, '03-writing-three-episodes', { dark: true })

      // 交给助手按集拆成三张画布
      const detail = app.page.getByTestId('playbook-script-detail')
      await detail.getByTestId('writing-primary').and(app.page.getByRole('button', { name: /交给助手制作/u })).click()
      const handoffDialog = app.page.getByTestId('handoff-dialog')
      const checkboxes = handoffDialog.getByRole('checkbox')
      await expect(checkboxes).toHaveCount(3)
      for (const box of await checkboxes.all()) {
        if (!await box.isChecked()) await box.check()
      }
      await handoffDialog.getByTestId('handoff-workspace').click()
      await app.page.getByRole('menuitem', { name: /添加工作区/u }).click()
      const picker = app.page.getByRole('dialog').filter({ hasText: '雾港灯塔' }).last()
      await picker.getByText('雾港灯塔', { exact: true }).click()
      await picker.getByRole('button', { name: '打开 雾港灯塔' }).click()
      await expect(handoffDialog.getByTestId('handoff-workspace')).toContainText('雾港灯塔')
      await captureWalkthroughStep(app.page, '04-handoff-dialog')
      await handoffDialog.getByRole('button', { name: '填入对话', exact: true }).click()

      const productionInput = app.page.locator('[data-ordinary=true] [data-composer-input]')
      await expect(productionInput).toContainText('请制作《雾港灯塔》')
      for (const episode of [1, 2, 3]) await expect(productionInput).toContainText(`第 ${String(episode)} 集（v1）`)
      await captureWalkthroughStep(app.page, '05-handoff-prefilled', { dark: true })

      await productionInput.press('Enter')
      await expect(app.page.getByText('已按集拆成三张画布：第 1 集、第 2 集、第 3 集。', { exact: true })).toBeVisible()
      for (const ep of [1, 2, 3]) {
        await expect(app.page.getByRole('button', { name: `打开第 ${String(ep)} 集` })).toBeVisible()
      }
      expect(new Set(sources.map(source => source.documentId)).size).toBe(3)
      expect(sources.map(source => source.version)).toEqual([1, 1, 1])
      await expect(app.page.locator('[data-row-key^="session:"]').filter({ hasText: '制作《雾港灯塔》第 1–3 集' })).toBeVisible()
      await captureWalkthroughStep(app.page, '06-split-three-canvases', { dark: true })

      // 打开第 1 集画布并提取角色和场景
      await app.page.getByRole('button', { name: '打开第 1 集' }).click()
      await waitForEditorLayout(app.page, /^第 1 集$/u)
      const episodeText = app.page.locator('.react-flow__node-text').getByRole('textbox')
      await expect(episodeText).toHaveValue(EPISODE_SCRIPTS[0])
      await expect(app.page.locator('.react-flow__node-node_group')).toHaveCount(0)

      await app.openAssetsBoard()
      await app.page.getByRole('button', { name: '让助手从剧本里提取', exact: true }).click()
      await app.page.getByRole('button', { name: '关闭抽屉', exact: true }).click()
      await app.page.getByRole('button', { name: '发送消息', exact: true }).click()
      await expect(app.page.getByText('已从第一集提取角色「林岚」与场景「雾港灯塔」，本工作区各集均可共用。', { exact: true })).toBeVisible()

      await app.openAssetsBoard()
      await app.expectAssetVisible('林岚')
      await app.expectAssetVisible('雾港灯塔')
      await captureWalkthroughStep(app.page, '07-ep1-assets-extracted', { dark: true })
      await app.page.getByRole('button', { name: '关闭抽屉', exact: true }).click()

      // 打开第 2 集画布：沿用已有角色 → 分镜 → 生图
      await openNamedCanvas(app.page, /^第 2 集$/u)
      await expect(episodeText).toHaveValue(EPISODE_SCRIPTS[1])
      const inputBox = await app.page.locator('[data-composer-card]:visible').boundingBox()
      await app.chat(promptStoryboard)

      await app.waitForApprovalPrompt()
      const approval = app.page.locator('[data-approval-card="interactive"]')
      await expect(approval).toContainText('第 2 集')
      const approvalBox = await approval.boundingBox()
      expect(approvalBox?.x).toBe(inputBox?.x)
      expect(approvalBox?.width).toBe(inputBox?.width)
      await expect(approval).toContainText('自备密钥参考价')
      await expect(approval).toContainText('助手')
      await expect(approval).not.toContainText(INTERNAL_LEAK_PATTERN)
      const locate = approval.getByRole('button', { name: /第一镜首帧.*定位/u })
      await expect(locate).toBeVisible()
      const progress = app.page.locator('[data-process-activity="tools"]').filter({ hasText: /正在调用工具\s*·\s*图片生成/u })
      await expect(progress).toBeVisible()
      await expect(progress).not.toContainText(INTERNAL_LEAK_PATTERN)
      await captureWalkthroughStep(app.page, '08-ep2-spend-approval', { dark: true })
      await locate.click()
      await expect(await app.waitForNode('第一镜首帧')).toHaveClass(/\bselected\b/u)
      await expect(approval).toBeVisible()
      await clearCanvasSelection(app.page)
      await app.approveSpend({ scope: 'once' })

      const firstFrameNode = await app.waitForNode('第一镜首帧')
      await expect.poll(() =>
        firstFrameNode.locator('img').first().evaluate(el => (el as HTMLImageElement).naturalWidth),
      ).toBeGreaterThan(0)
      await expect(app.page.getByText('已沿用角色林岚和场景雾港灯塔写出两镜分镜，并生成第一镜首帧图片。', { exact: true })).toBeVisible()
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()
      await captureWalkthroughStep(app.page, '09-ep2-storyboard-and-image')

      // 生视频与尾帧接续，并在第二镜运行中重启应用
      video2GateArmed = true
      await app.chat(promptVideos)
      await app.waitForApprovalPrompt()
      await expect(approval).toContainText('第一镜视频')
      await expect(app.page.locator('[data-process-activity="tools"]').filter({ hasText: /正在调用工具\s*·\s*视频生成/u })).toBeVisible()
      await expect(approval).not.toContainText(INTERNAL_LEAK_PATTERN)
      await expect.poll(() => approval.locator('img').evaluateAll(items => items.some(item => item instanceof HTMLImageElement && item.naturalWidth > 0))).toBe(true)
      await captureWalkthroughStep(app.page, '09b-video-approval', { dark: true })
      await app.approveSpend({ scope: 'once' })
      await expect(approval).toContainText('第二镜视频')
      await expect(approval).not.toContainText(INTERNAL_LEAK_PATTERN)
      const tailFrame = approval.locator('img')
      await expect(tailFrame).toHaveAttribute('src', /[?]v=thumb/u)
      await expect.poll(() => tailFrame.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      const tailFrameUrl = await tailFrame.getAttribute('src')
      await app.approveSpend({ scope: 'always' })
      await expect.poll(() => video2Polling).toBe(true)
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()
      const shot1Video = await app.waitForNode('第一镜视频')
      const shot2Video = await app.waitForNode('第二镜视频')
      await expect(shot1Video.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(shot2Video.locator('[data-run-status="running"]').first()).toBeVisible()
      await expect(app.page.locator('[data-hua-tasks-toast]')).toContainText('Seedance 2.0')
      await captureWalkthroughStep(app.page, '10-ep2-video-running-before-restart')

      await app.restart()
      await app.resizeWindow(1440, 900)
      video2Gate.resolve()
      await openNamedCanvas(app.page, /^第 2 集$/u, true)

      const resumedShot1 = await app.waitForNode('第一镜视频')
      const resumedShot2 = await app.waitForNode('第二镜视频')
      const history = app.page.locator('[data-approval-card="history"]').filter({ hasText: '第二镜视频' })
      await expect(history.locator('img')).toHaveAttribute('src', tailFrameUrl!)
      await expect(resumedShot1.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(resumedShot2.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(resumedShot2.getByTestId('video-continuation-preview')).toHaveAttribute('data-continuation-state', 'ready')
      await expect(app.page.getByText('两段视频已全部生成完成，第二镜已接续第一镜尾帧。', { exact: true })).toBeVisible()
      expect(app.providerReplay?.videoRequests).toHaveLength(2)
      expect(app.providerReplay?.videoRequests[1]?.body.content).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'image_url', role: 'first_frame' })]),
      )
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()
      await expect(app.page.locator('[data-hua-tasks-toast]')).toContainText('Seedance 2.0')
      await captureWalkthroughStep(app.page, '11-ep2-restarted-videos-connected', { dark: true })

      // 成片（配乐、字幕）
      createSineWave(join(wsDir, '海浪配乐.wav'), 4)
      await app.chat(promptCompose)
      await expect(app.page.getByText('成片已加入海浪配乐和两句字幕并完成合成。', { exact: true })).toBeVisible({ timeout: 90_000 })

      await app.page.getByTestId('canvas-compose').click()
      const composeDialog = app.page.getByTestId('canvas-compose-dialog')
      const preview = composeDialog.getByLabel('最近成片')
      await expect(preview).toHaveJSProperty('videoWidth', 1920, { timeout: 60_000 })
      await expect.poll(() => preview.evaluate(el => (el as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)
      await captureWalkthroughStep(app.page, '12-ep2-compose-preview', { dark: true })
      await app.page.keyboard.press('Escape')
      await expect(composeDialog).toHaveCount(0)

      // 导出成片和剪映素材
      await app.chat(promptExport)
      await expect(
        app.page.getByText(exportReply, { exact: true }),
      ).toBeVisible()

      const movieDir = join(wsDir, '导出/成片')
      const exportedMovies = (await readdir(movieDir)).filter(file => file.endsWith('.mp4'))
      expect(exportedMovies).toHaveLength(1)
      expectMovie(join(movieDir, exportedMovies[0]!))

      const jianyingDir = join(wsDir, '导出/第 2 集-剪映素材')
      const srt = await expectEditingMaterials(jianyingDir, [video1NodeId, video2NodeId], 0.65)
      expect(srt).toContain('灯塔窗前展开旧信')
      expect(srt).toContain('浓雾深处亮起船灯')
      await captureWalkthroughStep(app.page, '13-ep2-exported-movie-and-jianying')

      // 开始新片子时提醒新建工作区
      await app.chat(promptNewFilm)
      await expect(app.page.getByText(newFilmReminder, { exact: true })).toBeVisible()
      await captureWalkthroughStep(app.page, '14-new-film-workspace-reminder', { dark: true })

      await app.chat(promptAgreeWorkspace)
      await expect(app.page.getByText('新工作区已建好，请在左侧打开「星际温室」。', { exact: true })).toBeVisible()
      const newWorkspaceDir = join(app.home, 'Documents', 'deepseek-harness', '星际温室')
      expect(existsSync(newWorkspaceDir)).toBe(true)

      await expandSidebar(app.page)
      await app.page.getByText('星际温室', { exact: true }).click()
      await expect(
        app.page.getByText('已在独立工作区「星际温室」收到新片剧本，随时可以开始制作。', { exact: true }),
      ).toBeVisible()
      await captureWalkthroughStep(app.page, '15-new-workspace-handed-over')
    } finally {
      video2Gate.resolve()
    }
  }, {
    mediaImport: true,
    saveMovie: true,
    patch: BROWSE_WORKSPACES,
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, respond),
    asyncProviders: {
      videoPollsBeforeSuccess: 1,
      videoClips: [1, 2],
      beforeVideoPoll: async (taskId, pollAttempt) => {
        if (video2GateArmed && taskId === 'cgt-e2e-002' && pollAttempt === 0) {
          video2Polling = true
          await video2Gate.promise
        }
      },
    },
  })
})

test('同一创作主线全部由人手动操作画布与成片，不经助手并在中途重启恢复', async () => {
  test.setTimeout(300_000)

  let writeCount = 0
  let assistantChatCalls = 0
  let manualVideo2Polling = false
  let manualVideo2Armed = false
  const manualVideo2Gate = Promise.withResolvers<void>()

  await withApp(async app => {
    try {
      await app.resizeWindow(1440, 900)
      await useChinese(app.page)
      await openFirstSession(app.page)

      // 1) 手动新建并切换到工作区「雾港来信」
      const wsDir = join(app.home, '雾港来信')
      await mkdir(wsDir, { recursive: true })
      await switchWorkspaceByPicker(app.page, '雾港来信')
      await expect(app.page.getByRole('button', { name: '选择工作区', exact: true })).toHaveText('雾港来信')

      await captureWalkthroughStep(app.page, 'manual-00-new-workspace')

      // 2) 在文字创作写出带三集的剧本（只用工作台按钮，不发助手对话）
      await authorThreeEpisodeWork(
        app.page,
        '手动三集剧本',
        '雾港来信',
        '林岚在雾港接信、灯下读信，最后提灯迎接归来的木船。',
      )
      await captureWalkthroughStep(app.page, 'manual-01-writing-three-episodes')

      // 3) 不经助手，手动建立三张画布并重命名为「第 1 集」「第 2 集」「第 3 集」，手动放置文本节点
      for (const ep of [1, 2, 3]) {
        await openCanvasGallery(app.page)
        await app.page.getByRole('list').getByRole('button', { name: /^(New canvas|新建画布)$/u }).click()
        await waitForEditorLayout(app.page, /Untitled canvas|未命名画布/u)
        await app.page.getByRole('button', { name: '新建节点', exact: true }).click()
        await app.page.locator('[data-node-kind="text"]').click()
        await expect(app.page.locator('.react-flow__node-text')).toHaveCount(1)
        await openCanvasGallery(app.page)
        const untitled = `未命名画布 ${String(ep)}`
        await app.page.getByRole('button', { name: `更多 · ${untitled}`, exact: true }).click()
        await app.page.getByRole('menuitem', { name: '重命名', exact: true }).click()
        const dialog = app.page.getByRole('dialog', { name: '重命名' })
        await dialog.getByLabel('画布名称').fill(`第 ${String(ep)} 集`)
        await dialog.getByRole('button', { name: '保存', exact: true }).click()
        await expect(dialog).toHaveCount(0)
        await expect(app.page.getByRole('list').getByTitle(`第 ${String(ep)} 集`)).toBeVisible()
      }
      await captureWalkthroughStep(app.page, 'manual-02-three-canvases-gallery', { dark: true })

      // 4) 打开「第 1 集」手动新建角色与场景并上传参考图
      await openNamedCanvas(app.page, /^第 1 集$/u)
      await app.page.locator('.react-flow__node-text').click({ position: { x: 24, y: 20 } })
      await captureWalkthroughStep(app.page, 'manual-03-ep1-text-node-selected')

      const board = await app.openAssetsBoard()
      await board.getByRole('button', { name: '手动新建', exact: true }).click()
      const assetForm = app.page.getByTestId('hua-assets-form-dialog')
      await expect(app.page.getByRole('dialog').filter({ has: assetForm })).toHaveCSS('width', '640px')
      await app.page.getByPlaceholder(/输入清晰/).fill('林岚')
      await app.page.getByPlaceholder(/补充外貌/).fill('穿黄色雨衣的守夜人')
      await app.page.getByRole('button', { name: '创建资产', exact: true }).click()
      const detailPanel = app.page.getByTestId('hua-asset-detail-panel')
      await expect(detailPanel).toContainText('林岚')
      const charChooser = app.page.waitForEvent('filechooser')
      await app.page.getByRole('button', { name: '上传图片', exact: true }).click()
      await (await charChooser).setFiles({
        name: 'linlan.png',
        mimeType: 'image/png',
        buffer: Buffer.from(MOCK_PNG_BASE64.character, 'base64'),
      })
      await expect(detailPanel.getByRole('button', { name: /在媒体查看器中打开图片/u })).toBeVisible()
      await app.page.getByRole('button', { name: '返回列表', exact: true }).click()

      await board.getByRole('button', { name: '新建', exact: true }).click()
      await app.page.getByRole('radio', { name: /场景/u }).click()
      await app.page.getByPlaceholder(/输入清晰/).fill('雾港灯塔')
      await app.page.getByPlaceholder(/补充外貌|补充环境|补充/).fill('夜雨中的石砌灯塔与栈桥')
      await app.page.getByRole('button', { name: '创建资产', exact: true }).click()
      await expect(detailPanel).toContainText('雾港灯塔')
      const sceneChooser = app.page.waitForEvent('filechooser')
      await app.page.getByRole('button', { name: '上传图片', exact: true }).click()
      await (await sceneChooser).setFiles({
        name: 'lighthouse.png',
        mimeType: 'image/png',
        buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
      })
      await expect(detailPanel.getByRole('button', { name: /在媒体查看器中打开图片/u })).toBeVisible()
      await app.page.getByRole('button', { name: '返回列表', exact: true }).click()
      await captureWalkthroughStep(app.page, 'manual-04-ep1-manual-assets', { dark: true })
      await app.page.getByRole('button', { name: '关闭抽屉', exact: true }).click()

      // 5) 手动新建分镜文档，切到「第 2 集」沿用第 1 集角色、手动生图、手动连线生视频与尾帧接续
      await app.openDocumentsPanel()
      await app.page.getByRole('combobox', { name: '文档范围' }).selectOption({ label: '雾港来信' })
      await app.page.getByRole('button', { name: '新建文档', exact: true }).click()
      const docModal = app.page.getByTestId('create-document-modal')
      await docModal.getByLabel('标题').fill('第 2 集手动分镜')
      await docModal.getByLabel(/文档类型/).click()
      await app.page.getByRole('menuitem', { name: '分镜', exact: true }).click()
      await docModal.getByLabel(/初始正文/).fill('镜头一：@林岚 在 @雾港灯塔 展开信纸。\n镜头二：@林岚 望向浓雾中的船灯。')
      await docModal.getByRole('button', { name: '创建', exact: true }).click()
      await expect(docModal).toHaveCount(0)
      const storyboard = await app.selectDocument('第 2 集手动分镜')
      await expect(storyboard).toContainText('望向浓雾中的船灯')
      await captureWalkthroughStep(app.page, 'manual-05-ep2-manual-storyboard')

      await openNamedCanvas(app.page, /^第 2 集$/u)
      // 在第 2 集打开资产抽屉确认同一工作区里的角色仍在
      const ep2Board = await app.openAssetsBoard()
      const linLanCard = ep2Board.getByRole('button', { name: /林岚.*角色/u })
      await expect(linLanCard).toBeVisible()
      await app.page.getByRole('button', { name: '关闭抽屉', exact: true }).click()

      // 手动移除占位文本节点后先缩小画布，在无重叠位置依次添加生图与两段接续生视频节点
      await app.page.locator('.react-flow__node-text').click({ position: { x: 24, y: 20 } })
      await app.page.keyboard.press('Delete')
      await expect(app.page.locator('.react-flow__node-text')).toHaveCount(0)
      await expect(app.page.locator('[data-canvas-surface] [data-sync]')).toHaveAttribute('data-sync', 'synced')
      for (let i = 0; i < 2; i++) {
        await app.page.getByRole('button', { name: /^(Zoom out|缩小)$/u }).click()
      }

      const imgPoint = await panePoint(app.page, 0.18, 0.42)
      await app.page.mouse.dblclick(imgPoint.x, imgPoint.y)
      await app.page.locator('[data-canvas-add-menu] [data-node-kind="image_generation"]').click()
      const imageNode = app.page.locator('.react-flow__node-image_generation').first()
      await expect(imageNode).toBeVisible()
      const dock = app.page.getByTestId('generation-composer')
      const references = dock.locator('[data-media-slot="inputImages"]')
      await references.getByRole('button', { name: '资产', exact: true }).click()
      const picker = app.page.getByRole('dialog', { name: '资产', exact: true })
      await picker.getByRole('button', { name: '林岚', exact: true }).click()
      await expect(references.locator('img')).toBeVisible()
      const promptInput = dock.getByRole('textbox', { name: '提示词', exact: true })
      await promptInput.fill('@林岚 在 @雾港灯塔 煤油灯下展开旧信')
      await captureWalkthroughStep(app.page, 'manual-05b-character-reference')
      await dock.getByTestId('node-run-button').click()
      await expect(imageNode.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect.poll(() =>
        imageNode.locator('img').first().evaluate(el => (el as HTMLImageElement).naturalWidth),
      ).toBeGreaterThan(0)
      expect(app.providerReplay?.imageRequests).toHaveLength(1)
      expect(app.providerReplay?.imageRequests[0]?.body.images).toEqual([MOCK_PNG_BASE64.character])
      await clearCanvasSelection(app.page)

      const v1Point = await panePoint(app.page, 0.5, 0.65)
      await app.page.mouse.dblclick(v1Point.x, v1Point.y)
      await app.page.locator('[data-canvas-add-menu] [data-node-kind="video_generation"]').click()
      const videoNodes = app.page.locator('.react-flow__node-video_generation')
      await expect(videoNodes).toHaveCount(1)
      const v1Id = await videoNodes.nth(0).getAttribute('data-id')
      const video1 = app.page.locator(`.react-flow__node[data-id="${v1Id}"]`)
      await promptInput.fill('林岚在灯塔窗前展开旧信')
      await clearCanvasSelection(app.page)

      const v2Point = await panePoint(app.page, 0.82, 0.42)
      await app.page.mouse.dblclick(v2Point.x, v2Point.y)
      await app.page.locator('[data-canvas-add-menu] [data-node-kind="video_generation"]').click()
      await expect(videoNodes).toHaveCount(2)
      const v2Id = await videoNodes.nth(1).getAttribute('data-id')
      const video2 = app.page.locator(`.react-flow__node[data-id="${v2Id}"]`)
      await promptInput.fill('镜头顺着林岚视线推向浓雾中的船灯')
      await clearCanvasSelection(app.page)
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()

      // 手动拖线：首帧图片 -> 第一镜视频（首帧），第一镜视频 -> 第二镜视频（尾帧接续）
      await dragHandleOntoNode(app.page, imageNode, video1)
      await expect(app.page.locator('g[data-edge-slot="firstFrame"]')).toHaveCount(1)
      await dragHandleOntoNode(app.page, video1, video2)
      await expect(app.page.locator('g[data-edge-kind="continuation"]')).toHaveCount(1)
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()
      await captureWalkthroughStep(app.page, 'manual-06-ep2-wired-flow')

      // 手动依次触发运行，并在第二镜运行中重启桌面应用
      await video1.click({ position: { x: 32, y: 24 } })
      await dock.getByTestId('node-run-button').click()
      await expect(video1.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await clearCanvasSelection(app.page)

      manualVideo2Armed = true
      await video2.click({ position: { x: 32, y: 24 } })
      await dock.getByTestId('node-run-button').click()
      await expect.poll(() => manualVideo2Polling).toBe(true)
      await expect(video2.locator('[data-run-status="running"]').first()).toBeVisible()

      await captureWalkthroughStep(app.page, 'manual-06b-running-before-restart')
      await app.restart()
      await app.resizeWindow(1440, 900)
      manualVideo2Gate.resolve()
      await openNamedCanvas(app.page, /^第 2 集$/u, true)

      const restoredVideo1 = app.page.locator(`.react-flow__node[data-id="${v1Id}"]`)
      const restoredVideo2 = app.page.locator(`.react-flow__node[data-id="${v2Id}"]`)
      await expect(restoredVideo1.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(restoredVideo2.locator('[data-run-status="succeeded"]').first()).toBeVisible()
      await expect(restoredVideo2.getByTestId('video-continuation-preview')).toHaveAttribute('data-continuation-state', 'ready')
      await app.page.getByRole('button', { name: '适应视图', exact: true }).click()
      expect(app.providerReplay?.videoRequests).toHaveLength(2)
      expect(app.providerReplay?.videoRequests[1]?.body.content).toContainEqual(
        expect.objectContaining({ type: 'image_url', role: 'first_frame' }),
      )
      await expect(app.page.locator('[data-hua-tasks-toast]')).toContainText('Seedance 2.0')
      await captureWalkthroughStep(app.page, 'manual-07-ep2-restarted-videos-ready', { dark: true })

      // 6) 手动打开「成片」弹窗：选片、配乐、字幕、合成并「另存为…」导出成片 MP4
      await app.page.getByTestId('canvas-compose').click()
      const composeDialog = app.page.getByTestId('canvas-compose-dialog')
      const clipBoxes = composeDialog.getByRole('checkbox')
      await expect(clipBoxes).toHaveCount(2)
      const titles = ['生成视频 1', '生成视频 2']
      for (const [index, node] of [restoredVideo1, restoredVideo2].entries()) {
        const poster = node.locator('img[src*="?v=poster"]').first()
        await expectDecoded(poster, 'poster', 128)
        const choice = clipBoxes.nth(index)
        const label = composeDialog.locator('label').filter({ has: app.page.getByRole('checkbox') }).nth(index)
        await expect(label.locator('strong')).toHaveText(titles[index]!)
        await expect(label.locator('img')).toHaveAttribute('src', await poster.getAttribute('src') ?? '')
        await choice.check()
      }
      await captureWalkthroughStep(app.page, 'manual-07b-clip-picker')
      await composeDialog.getByRole('button', { name: '添加片段 (2)', exact: true }).click()

      await expect(composeDialog.getByRole('group', { name: /^片段/ }).locator('strong')).toHaveText(titles)
      await composeDialog.getByRole('button', { name: '+ 字幕', exact: true }).click()
      await composeDialog.getByLabel('字幕内容').fill('煤油灯下展开旧信')

      const wavPath = join(app.home, '风雪配乐.wav')
      createSineWave(wavPath, 4)
      await composeDialog.getByRole('button', { name: '+ 配乐', exact: true }).click()
      const audioChooser = app.page.waitForEvent('filechooser')
      await composeDialog.getByRole('button', { name: '上传音频', exact: true }).click()
      await (await audioChooser).setFiles(wavPath)
      await composeDialog.getByLabel('音量（%）').fill('70')
      await expect(composeDialog.getByRole('button', { name: '合成', exact: true })).toBeEnabled()
      await composeDialog.getByRole('button', { name: '导出剪辑素材', exact: true }).click()
      await expect(composeDialog.getByText('已导出剪辑素材包')).toBeVisible()
      await expect(composeDialog.getByText(/未接入剪映扩展.*使用手册/)).toBeVisible()
      const srt = await expectEditingMaterials(join(app.home, 'materials'), [v1Id, v2Id], 0.7)
      expect(srt).toContain('煤油灯下展开旧信')
      await captureWalkthroughStep(app.page, 'manual-08-compose-tracks-subtitles', { dark: true })

      await composeDialog.getByRole('button', { name: '合成', exact: true }).click()
      const preview = composeDialog.getByLabel('最近成片')
      await expect(preview).toHaveJSProperty('videoWidth', 1920, { timeout: 60_000 })
      await expect.poll(() => preview.evaluate(el => (el as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)
      await composeDialog.getByRole('button', { name: '另存为…', exact: true }).click()
      await expect(composeDialog.getByText('已保存 movie.mp4', { exact: true })).toBeVisible()
      await captureWalkthroughStep(app.page, 'manual-09-compose-saved')
      await app.page.keyboard.press('Escape')
      await expect(composeDialog).toHaveCount(0)

      expectMovie(join(app.home, 'movie.mp4'))

      // 7) 手动切换工作区，核对新片画布列表。
      const nextWsDir = join(app.home, '海边木屋')
      await mkdir(nextWsDir, { recursive: true })
      await switchWorkspaceByPicker(app.page, '海边木屋')
      await expect(app.page.getByRole('button', { name: '选择工作区', exact: true })).toHaveText('海边木屋')
      await openCanvasGallery(app.page)
      await expect(app.page.getByRole('list').getByTitle(/^第 [123] 集$/u)).toHaveCount(0)
      await captureWalkthroughStep(app.page, 'manual-10-new-workspace-isolated')

      expect(writeCount).toBe(3)
      // 只允许写作工作台的请求及其完成通知。
      expect(assistantChatCalls).toBe(0)
    } finally {
      manualVideo2Gate.resolve()
    }
  }, {
    mediaImport: true,
    saveMovie: true,
    patch: BROWSE_WORKSPACES,
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const joined = blocks.map(block => block.text ?? '').join('\n')
      if (joined.includes(EPISODE_INSTRUCTION)) {
        const draft = EPISODE_SCRIPTS[writeCount] ?? EPISODE_SCRIPTS[2]
        writeCount += 1
        return draft
      }
      // 每集工作台任务结束会唤醒写作会话，不是作者向画布助手发送的消息。
      const latest = blocks.findLast(block => block.type === 'text' && !block.text?.startsWith('<system-reminder>'))
      if (latest?.text?.startsWith('background job hua-chain-') && latest.text.includes('(hua-chain: screenplay ')) {
        return options.defaultReply
      }
      assistantChatCalls += 1
      return options.defaultReply
    }),
    asyncProviders: {
      videoPollsBeforeSuccess: 1,
      videoClips: [1, 2],
      beforeVideoPoll: async (taskId, pollAttempt) => {
        if (manualVideo2Armed && taskId === 'cgt-e2e-002' && pollAttempt === 0) {
          manualVideo2Polling = true
          await manualVideo2Gate.promise
        }
      },
    },
  })
})
