/** 桌面版与浏览器版共用：助手按接口文档接入模型，用户填密钥并生成，重启后继续，再停用和卸载。 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, type Page } from 'playwright/test'
import { RIVER_CLIENT, RIVER_KEY, type startRiverVendor } from '../fixtures/river-vendor.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from '../fixtures/three-shot-llm.ts'
import { approveSpend, waitForApprovalPrompt } from './approval.ts'
import { beginConnection } from './canvas.ts'
import { expandSidebar } from './sidebar.ts'
import { captureThemes, sendMessage } from './creation.ts'
import { closeConnectionResult, connectionCard, openModelsSettings } from './product-ui.ts'

const template = join(import.meta.dirname, '../../packages/agent/skills/model-plugin/template')
const relayTemplate = join(import.meta.dirname, '../fixtures/mogu-relay')
const relayImage = 'image/openai/gpt-image-1'
const relayVideo = 'video/volcengine/doubao-seedance-2-0-260128'
type Vendor = Awaited<ReturnType<typeof startRiverVendor>>

const ASK = {
  connect: '帮我接入这个模型',
  image: '密钥填好了，试生成一张雪山',
  pauseReview: '审核还在进行，现在停用 River',
  resumeReview: '打开 River 继续刚才的备案',
  disable: '先停用 River 插件',
  enable: '重新启用 River 插件',
  remove: '把 River 插件卸载掉',
} as const

const apiDocument = (baseUrl: string) => [
  `${ASK.connect}。River 接口文档：地址 ${baseUrl}，请求头 Authorization: Bearer 密钥。`,
  '生图 POST /images，直接返回 url。生视频 POST /videos 返回 id，再查询 GET /videos/{id}，完成后返回 url 和 seconds。',
  '参数 model（still 或 motion）、prompt、ratio（16:9 或 9:16）、inputs。GET /models 免费。',
].join('')

const relayDocument = (baseUrl: string) => [
  `${ASK.connect}。River 中转站接口文档，地址 ${baseUrl}，为已有 ${relayImage} 和 ${relayVideo} 增加渠道。`,
  '每次请求带 X-Client 和 Api-Key 两把密钥，X-Region 可选 east 或 west，X-Project 填项目名。GET /models 免费。',
  'POST /images/generations 传 model、prompt、size、quality、n=1、response_format=url，返回 data[0].url。',
  'POST /videos/generations 传 model=doubao-seedance-2-0、content（含 type=text 的提示词）、duration、ratio、resolution，返回 id。',
  '真人模式下图片须备案，沿用连接认证和账号空间。GET /assets?page=1&page_size=1 免费检查，按 name 模糊查 items，用 name 精确匹配 id。无删除接口。',
  'POST /assets 传 asset_type=image、source_url（临时 HTTPS 地址）和 name，返回 id。GET /assets/{id} 返回 status（processing/failed/disabled/active），通过后以 asset://编号传给视频接口。',
  'GET /videos/generations/{id} 返回 id、status（running/failed/succeeded）、content.video_url 和 usage.billable_output_seconds。',
].join('')

/** 脚本化助手沿用蘑菇云的报文与路径，按 River 接口文档改写认证和配置。 */
function relaySource(source: string, base: string) {
  return source.replaceAll('蘑菇云', 'River').replace('https://relay.example.invalid/v1', base)
    .replace('    models: [],', `    settings: [
      { type: 'secret', key: 'client', label: { zh: '客户密钥', en: 'Client key' } },
      { type: 'secret', key: 'token', label: { zh: '访问令牌', en: 'Access token' } },
      { type: 'text', key: 'project', label: { zh: '项目名称', en: 'Project' } },
      { type: 'select', key: 'region', label: { zh: '区域', en: 'Region' }, default: 'east', options: [
        { value: 'east', label: { zh: '东区', en: 'East' } }, { value: 'west', label: { zh: '西区', en: 'West' } },
      ] },
    ],
    authHeaders: { 'X-Client': 'client', 'Api-Key': 'token', 'X-Region': 'region', 'X-Project': 'project' },
    models: [],`)
}

function resultText(block: ScriptedMessageBlock): string {
  return typeof block.content === 'string' ? block.content : (block.content ?? []).map(item => item.text ?? '').join('\n')
}

/**
 * 脚本化的助手：读指南、写文件、安装、核对模型，再请用户填密钥。
 * @param vendor - 接口文档指向的模拟厂商。
 * @returns 传给应用夹具的模型，以及模型收到过的全部内容。
 */
export function modelPluginAssistant(vendor: Vendor) {
  const target = vendor.relay ? '@local/mogu-relay' : '@local/river-generation'
  const image = vendor.relay ? relayImage : 'image/river/still'
  const received: string[] = []
  const manage = (args: object, done: string) => (results: readonly string[]): ScriptedLlmReply =>
    results.length ? done : { name: 'plugin_manager', input: { target, ...args } }
  const replies: Record<string, (results: readonly string[]) => ScriptedLlmReply | Promise<ScriptedLlmReply>> = {
    async [ASK.connect](results) {
      const files = ['package.json', 'cordis.patch.yml', 'index.js']
      if (!results.length) return { name: 'skill', input: { name: 'model-plugin' } }
      const file = files[results.length - 1]
      if (file) {
        const source = await readFile(join(vendor.relay ? relayTemplate : template, file), 'utf8')
        if (vendor.relay) {
          expect(results[0]).toContain('`channels`')
          expect(results[0]).toContain('ctx.mediaReview.register(review)')
        } else expect(results[0]).toContain(source.trim())
        return { name: 'write', input: {
          file_path: `river-generation/${file}`, content: vendor.relay
            ? relaySource(source, vendor.baseUrl) : source.replace('http://127.0.0.1:9234/v1', vendor.baseUrl),
        } }
      }
      const path = /<path>(.+?)<\/path>/.exec(results[1] ?? '')?.[1]
      if (!path) throw new Error('写入结果没有给出文件路径')
      if (results.length === 4) return { name: 'plugin_manager', input: { action: 'install_bundle', target: dirname(path) } }
      if (results.length === 5) {
        expect(results[4]).toMatch(/application\W+applied/)
        return { name: vendor.relay ? 'list_vendors' : 'list_models', input: {} }
      }
      if (vendor.relay) {
        expect(results[5]).toContain('River')
        return 'River 已接入。请在设置里为图片和视频各建一个连接，密钥不要发到对话里。'
      }
      expect(results[5]).toContain('image/river/still')
      expect(results[5]).toContain('video/river/motion')
      return 'River 已接入，图片模型是 Still，视频模型是 Motion。\n\n请打开「设置 → 生成模型 → 新增连接」，选择 River 并填入密钥，图片和视频各建一个连接。密钥不要发到对话里。填好后告诉我，我来试生成一张。'
    },
    [ASK.image](results) {
      if (!results.length) return { name: 'canvas_add_nodes', input: { nodes: [{
        nodeType: 'image_generation', title: '雪山', model: image, prompt: '黑白电影质感，云雾绕着雪山',
      }] } }
      if (results.length === 1) return { name: 'canvas_set_default', input: { kind: 'image', model: image } }
      if (results.length > 2) return '试生成已提交，结果会显示在画布的「雪山」节点上。'
      const nodeId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?= \[image_generation\])/.exec(results[0] ?? '')?.[0]
      if (!nodeId) throw new Error('新建节点没有返回 ID')
      return { name: 'generate_image', input: { nodeId } }
    },
    [ASK.pauseReview]: manage({ action: 'set_bundle', enabled: false }, '已暂停素材备案。'),
    [ASK.resumeReview]: manage({ action: 'set_bundle', enabled: true }, '已恢复素材备案。'),
    [ASK.disable]: manage({ action: 'set_bundle', enabled: false }, '已停用。连接和密钥都还在。'),
    [ASK.enable]: manage({ action: 'set_bundle', enabled: true }, '已重新启用。'),
    [ASK.remove]: manage({ action: 'remove_bundle' }, '已卸载。生成过的内容、连接和密钥都保留。'),
  }
  return {
    received,
    llm: ({ apiKey }: { readonly apiKey: string }) => createScriptedLlmServer({ apiKey }, async (blocks, tools) => {
      received.push(JSON.stringify(blocks))
      if (!tools.length) return '接入 River'
      const asks = Object.keys(replies)
      const from = blocks.findLastIndex(block => block.type === 'text' && asks.some(ask => block.text?.startsWith(ask)))
      const ask = asks.find(text => blocks[from]?.text?.startsWith(text))
      const reply = ask && replies[ask]
      if (!reply) return '好的。'
      return reply(blocks.slice(from + 1).filter(block => block.type === 'tool_result').map(resultText))
    }),
  }
}

/** 两个阶段共用的画布与对话操作。 */
function controls(page: Page) {
  const node = (kind: 'image' | 'video') => page.locator(`.react-flow__node-${kind}_generation`)
  const composer = page.getByTestId('generation-composer')
  return {
    node, composer,
    /** 未播放的成片显示封面。 */
    async expectVideo() {
      const poster = node('video').getByRole('img', { name: '生成视频' })
      await expect(poster).toBeVisible()
      await expect.poll(() => poster.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    },
    /** 发送一条消息，同意一次操作，等到脚本中的回答。`shot` 保存等待同意时的窗口。 */
    async say(text: string, reply: string, shot?: string) {
      // 选中的节点会作为引用插入消息，先取消选择。
      await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
      await sendMessage(page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]'), text)
      await waitForApprovalPrompt(page)
      if (shot) await captureThemes(page, shot)
      await approveSpend(page)
      await expect(page.getByText(reply).last()).toBeVisible()
    },
  }
}

/**
 * 从接口文档到两种用途都已提交。返回时厂商已受理视频，尚未完成。
 * @param page - 已切换为中文、打开空白画布的窗口。
 * @param vendor - 用例启动的模拟厂商。
 */
export async function connectAndGenerate(page: Page, vendor: Vendor) {
  const { node, composer, say } = controls(page)
  await say(vendor.relay ? relayDocument(vendor.baseUrl) : apiDocument(vendor.baseUrl), '密钥不要发到对话里', 'ext-5-install')
  await captureThemes(page, 'ext-5-installed')

  const settings = await openModelsSettings(page)
  for (const use of ['图片', '视频']) {
    await settings.getByRole('button', { name: '新增连接' }).first().click()
    const dialog = page.getByRole('dialog', { name: '新增连接' })
    await dialog.getByRole('radio', { name: new RegExp(`^${use}`, 'u') }).click()
    await dialog.getByRole('button', { name: '继续' }).click()
    const fromOwner = vendor.relay && use === '图片'
    await dialog.getByRole('radio', { name: fromOwner ? /^OpenAI/ : /^River/ }).click()
    if (use === '图片') await captureThemes(page, 'ext-5-vendor')
    await dialog.getByRole('button', { name: '继续' }).click()
    if (vendor.relay) {
      if (fromOwner) await dialog.getByRole('radio', { name: /^River/ }).click()
      await dialog.getByLabel('项目名称').fill('studio')
      await dialog.getByText('东区', { exact: true }).click()
      await page.getByText('西区', { exact: true }).click()
      if (use === '图片') await captureThemes(page, 'upa-2-fields')
      await dialog.getByLabel('客户密钥').fill(RIVER_CLIENT)
      await dialog.getByLabel('访问令牌').fill(RIVER_KEY)
      await dialog.getByRole('radio', { name: /^中转站/ }).click()
      await dialog.getByLabel('地址', { exact: true }).fill('https://other.invalid/v1')
      if (fromOwner) await expect(dialog.getByLabel('API 密钥', { exact: true })).toHaveValue('')
      else {
        await expect(dialog.getByLabel('客户密钥')).toHaveValue('')
        await expect(dialog.getByLabel('访问令牌')).toHaveValue('')
      }
      await dialog.getByRole('radio', { name: fromOwner ? /^River/ : /^默认地址/ }).click()
      await expect(dialog.getByLabel('客户密钥')).toHaveValue(RIVER_CLIENT)
      await expect(dialog.getByLabel('访问令牌')).toHaveValue(RIVER_KEY)
    } else await dialog.getByLabel('API 密钥', { exact: true }).fill(RIVER_KEY)
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await expect(dialog.getByTestId('connection-test-result')).toContainText('可用，地址和密钥都已通过检查')
    if (use === '图片') await captureThemes(page, 'ext-5-tested')
    await closeConnectionResult(dialog)
  }
  await expect(connectionCard(page, /^River/)).toHaveCount(2)
  if (vendor.relay) {
    await settings.getByText('素材备案 · 未配置').click()
    await settings.getByRole('button', { name: '检查并保存' }).click()
    await expect(settings.getByText('素材备案 · 可用')).toBeVisible()
    expect(vendor.checks).toBe(1)
    expect(vendor.assets).toEqual([])
  }
  // 测试连接不提交生成。
  expect(vendor.submissions).toHaveLength(0)
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  await say(ASK.image, '试生成已提交', 'ext-5-spend')
  await expect(node('image').locator('img')).toBeVisible()
  await page.getByRole('button', { name: '适应视图' }).click()
  const preview = page.locator('[data-card-kind="image"] img').last()
  await expect.poll(() => preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await captureThemes(page, 'ext-5-image')

  // 新节点出现在视口中央，先把图片移开。
  const box = (await node('image').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 420, box.y + box.height / 2, { steps: 10 })
  await page.mouse.up()
  await page.getByRole('button', { name: '新建节点' }).click()
  await page.getByRole('menuitem', { name: '生成视频' }).click()
  await node('video').click()
  await composer.getByRole('button', { name: '模型', exact: true }).click()
  const choice = composer.locator(`[data-model-key="${vendor.relay ? relayVideo : 'video/river/motion'}"]`)
  await expect(choice).toHaveCount(1)
  await choice.click()
  await composer.getByRole('textbox', { name: '提示词' }).fill('镜头缓缓推向雪山，云雾散开')
  if (vendor.relay) {
    await page.getByRole('button', { name: '画布设置', exact: true }).click()
    const panel = page.getByRole('dialog', { name: '画布设置' })
    await panel.getByRole('switch', { name: '真人模式' }).click()
    await page.keyboard.press('Escape')
    await node('image').hover()
    await beginConnection(node('image').locator('[data-handle-id="output"]'))
    const target = (await node('video').boundingBox())!
    await page.mouse.move(target.x + target.width * 0.6, target.y + target.height * 0.3, { steps: 12 })
    await page.mouse.up()
    await expect(page.locator('g[data-edge-slot="firstFrame"]')).toHaveCount(1)
    await node('video').click({ position: { x: 32, y: 24 } })
  }
  // 画布在保存连接前已打开，可能还显示旧的连接状态。
  const recheck = composer.getByTestId('inspector-recheck-connection')
  await recheck.or(composer.locator('[data-testid="node-run-button"]:enabled')).first().waitFor()
  if (await recheck.isVisible()) await recheck.click()
  await composer.getByTestId('node-run-button').click()
  if (vendor.relay) {
    await expect.poll(() => vendor.inspections.length).toBeGreaterThan(0)
    // 备案中的任务还没有选定连接，停用中转插件同样会暂停它。
    await cancelStops(page, '@local/mogu-relay', 'River')
    await reopenCanvas(page)
    await say(ASK.pauseReview, '已暂停素材备案。')
    const count = vendor.inspections.length
    vendor.approveAsset()
    await expect(node('video').getByTestId('node-run-bar')).toContainText('已暂停')
    await captureThemes(page, 'mrv-5-paused')
    expect(vendor.inspections).toHaveLength(count)
    expect(vendor.submissions).toHaveLength(1)
    await say(ASK.resumeReview, '已恢复素材备案。')
  }
  await expect.poll(() => vendor.polled.length).toBeGreaterThan(0)
  await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')
  if (!vendor.relay) {
    await confirmStop(page, '@local/river-generation', 'River')
    await reopenCanvas(page)
    await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')
    await restartBundle(page, '@local/river-generation', 'River')
    const polls = vendor.polled.length
    await reopenCanvas(page)
    await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')
    await expect.poll(() => vendor.polled.length).toBeGreaterThan(polls)
    expect(vendor.submissions.filter(({ path }) => path === '/v1/videos')).toHaveLength(1)
  }
}

/** 打开用户厂商插件的详情页。 */
async function openBundle(page: Page, bundle: string) {
  await expandSidebar(page)
  await page.getByRole('button', { name: '插件', exact: true }).first().click()
  await page.locator(`[data-plugin-package="${bundle}"]`).getByRole('button').first().click()
  return page.locator(`[data-plugin-detail="${bundle}"]`)
}

async function reopenCanvas(page: Page) {
  await expandSidebar(page)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '画布', exact: true }).click()
  await page.getByRole('list').getByTitle(/未命名画布 1/).click()
}

/** 详情页的厂商行、整包、组件开关和卸载都先说明会暂停的任务数，取消后保持启用。 */
async function cancelStops(page: Page, bundle: string, vendor: string) {
  const detail = await openBundle(page, bundle)
  const toggles = [
    detail.getByRole('region', { name: '生成厂商' }).getByRole('switch', { name: vendor }),
    detail.getByRole('switch', { name: /^启用组件 / }),
    detail.getByRole('switch', { name: /^启用 (?!组件)/ }),
  ]
  const dialog = page.getByRole('dialog', { name: `停用${vendor}？` })
  for (const [index, toggle] of toggles.entries()) {
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(dialog).toContainText('会暂停 1 个任务')
    if (index === 0) await captureThemes(page, 'plg-ui-1-stop-confirm')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(toggle).toBeChecked()
  }
  await detail.getByRole('button', { name: /^卸载 / }).click()
  await page.getByRole('dialog').getByRole('button', { name: '卸载', exact: true }).click()
  const uninstall = page.getByRole('dialog', { name: `卸载${vendor}？` })
  await expect(uninstall).toContainText('会暂停 1 个任务')
  await uninstall.getByRole('button', { name: '取消' }).click()
  await expect(uninstall).toHaveCount(0)
  await expect(toggles[0]!).toBeChecked()
}

/** 取消各入口后，从组件开关确认停用，再用厂商行启用。 */
async function confirmStop(page: Page, bundle: string, vendor: string) {
  await cancelStops(page, bundle, vendor)
  const detail = page.locator(`[data-plugin-detail="${bundle}"]`)
  const row = detail.getByRole('region', { name: '生成厂商' }).getByRole('switch', { name: vendor })
  await detail.getByRole('switch', { name: /^启用组件 / }).click()
  await page.getByRole('dialog', { name: `停用${vendor}？` }).getByRole('button', { name: '停用' }).click()
  await expect(row).not.toBeChecked()
  await row.click()
  await expect(row).toBeChecked()
}

/** 有任务时从整包开关确认停用，再用同一开关启用。 */
async function restartBundle(page: Page, bundle: string, vendor: string) {
  const detail = await openBundle(page, bundle)
  const toggle = detail.getByRole('switch', { name: /^启用 (?!组件)/ })
  const row = detail.getByRole('region', { name: '生成厂商' }).getByRole('switch', { name: vendor })
  await toggle.click()
  const dialog = page.getByRole('dialog', { name: `停用${vendor}？` })
  await expect(dialog).toContainText('会暂停 1 个任务')
  await dialog.getByRole('button', { name: '停用' }).click()
  await expect(toggle).not.toBeChecked()
  await expect(row).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(row).toBeChecked()
}

/**
 * 重启后用原任务号取回视频，再停用、启用和卸载。
 * @param page - 重启后重新打开同一画布的窗口。
 * @param vendor - 受理过视频的模拟厂商。
 * @param received - 助手收到过的全部内容，用来确认没有密钥。
 */
export async function resumeAndRemove(page: Page, vendor: Vendor, received: readonly string[]) {
  const { node, composer, say, expectVideo } = controls(page)
  const checkModel = async (available: boolean) => {
    await node('image').click()
    await expect(composer).toBeVisible()
    await expect(composer.getByTestId('inspector-model-unavailable')).toHaveCount(available ? 0 : 1)
    await expect(node('image').locator('img')).toBeVisible()
    await expectVideo()
  }
  await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')
  vendor.finishVideo()
  await expectVideo()
  await page.getByRole('button', { name: '适应视图' }).click()
  await captureThemes(page, 'ext-5-video')
  expect(vendor.submissions.map(({ path, body }) => [path, body.model, body.ratio]))
    .toEqual([['/v1/images', 'still', '16:9'], ['/v1/videos', 'motion', '16:9']])
  expect(vendor.submissions.every(({ token }) => token)).toBe(true)
  expect(new Set(vendor.polled)).toEqual(new Set(['river-job-2']))

  await say(ASK.disable, '已停用。')
  await checkModel(false)
  await say(ASK.enable, '已重新启用。')
  await checkModel(true)
  await say(ASK.remove, '已卸载。')
  await checkModel(false)
  await captureThemes(page, 'ext-5-removed')
  await openModelsSettings(page)
  const cards = connectionCard(page, /^River/)
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText('••••test')
  await expect(cards.first()).toContainText('模型不可用')

  expect(vendor.submissions).toHaveLength(2)
  expect(received.length).toBeGreaterThan(0)
  expect(received.join('\n')).not.toContain(RIVER_KEY)
}

/** @param page 画布。@param vendor 模拟中转站。@param received 助手收到的消息。 */
export async function resumeRelay(page: Page, vendor: Vendor, received: readonly string[]) {
  const { node, say, expectVideo } = controls(page)
  await say(ASK.disable, '已停用。')
  await expect(node('video').getByTestId('node-run-bar')).toContainText('暂停')
  vendor.finishVideo()
  await say(ASK.enable, '已重新启用。')
  await expectVideo()
  await expect(node('image').locator('img')).toBeVisible()
  expect(vendor.submissions.map(({ path, body }) => [path, body.model])).toEqual([
    ['/v1/images/generations', 'gpt-image-1'], ['/v1/videos/generations', 'doubao-seedance-2-0'],
  ])
  expect(vendor.submissions.every(({ token }) => token)).toBe(true)
  expect(new Set(vendor.polled)).toEqual(new Set(['river-job-2']))
  expect(vendor.assets).toEqual([{
    asset_type: 'image', source_url: expect.stringMatching(/^https:\/\/temporary\.invalid\//), name: expect.stringMatching(/^hua-/),
  }])
  expect(vendor.submissions[1]?.body.content).toContainEqual(expect.objectContaining({ image_url: { url: 'asset://river-asset' } }))
  await captureThemes(page, 'upa-2-result')
  await say(ASK.remove, '已卸载。')
  await expandSidebar(page)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '资产', exact: true }).click()
  await page.getByTestId('hua-library').getByRole('button', { name: '备案管理' }).click()
  const manager = page.getByRole('dialog', { name: '备案管理' })
  await expect(manager.getByText('清理时间 · 已暂停')).toBeVisible()
  await manager.getByRole('button', { name: '仅清理本机记录' }).click()
  const confirm = page.getByRole('dialog', { name: '删除备案？' })
  await expect(confirm.getByText(/厂商处的副本仍在，需要到厂商控制台删除/)).toBeVisible()
  await captureThemes(page, 'mrv-5-local')
  await confirm.getByRole('button', { name: '仅清理本机记录' }).click()
  await expect(manager.getByText('暂无素材备案')).toBeVisible()
  for (const key of [RIVER_KEY, RIVER_CLIENT]) expect(received.join('\n')).not.toContain(key)
}
