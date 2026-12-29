/** 桌面版与浏览器版共用：助手按接口文档接入模型，用户填密钥并生成，重启后继续，再停用和卸载。 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, type Page } from 'playwright/test'
import { RIVER_KEY, type startRiverVendor } from '../fixtures/river-vendor.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from '../fixtures/three-shot-llm.ts'
import { approveSpend } from './approval.ts'
import { captureThemes, sendMessage } from './creation.ts'
import { closeConnectionResult, connectionCard, openModelsSettings } from './product-ui.ts'

const template = join(import.meta.dirname, '../../packages/agent/skills/model-plugin/template')
const target = '@local/river-generation'
type Vendor = Awaited<ReturnType<typeof startRiverVendor>>

const ASK = {
  connect: '帮我接入这个模型',
  image: '密钥填好了，试生成一张雪山',
  disable: '先停用 River 插件',
  enable: '重新启用 River 插件',
  remove: '把 River 插件卸载掉',
} as const

const apiDocument = (baseUrl: string) => [
  `${ASK.connect}。River 接口文档：地址 ${baseUrl}，请求头 Authorization: Bearer 密钥。`,
  '生图 POST /images，直接返回 url。生视频 POST /videos 返回 id，再查询 GET /videos/{id}，完成后返回 url 和 seconds。',
  '参数 model（still 或 motion）、prompt、ratio（16:9 或 9:16）、inputs。GET /models 免费。',
].join('')

function resultText(block: ScriptedMessageBlock): string {
  return typeof block.content === 'string' ? block.content : (block.content ?? []).map(item => item.text ?? '').join('\n')
}

/**
 * 脚本化的助手：读指南、写文件、安装、核对模型，再请用户填密钥。
 * @param vendor - 接口文档指向的模拟厂商。
 * @returns 传给应用夹具的模型，以及模型收到过的全部内容。
 */
export function modelPluginAssistant(vendor: Vendor) {
  const received: string[] = []
  const manage = (args: object, done: string) => (results: readonly string[]): ScriptedLlmReply =>
    results.length ? done : { name: 'plugin_manager', input: { target, ...args } }
  const replies: Record<string, (results: readonly string[]) => ScriptedLlmReply | Promise<ScriptedLlmReply>> = {
    async [ASK.connect](results) {
      const files = ['package.json', 'cordis.patch.yml', 'index.js']
      if (!results.length) return { name: 'skill', input: { name: 'model-plugin' } }
      const file = files[results.length - 1]
      if (file) {
        const source = await readFile(join(template, file), 'utf8')
        // 模板随指南完整发给助手，助手只改服务地址。
        expect(results[0]).toContain(source.trim())
        return { name: 'write', input: {
          file_path: `river-generation/${file}`, content: source.replace('http://127.0.0.1:9234/v1', vendor.baseUrl),
        } }
      }
      const path = /<path>(.+?)<\/path>/.exec(results[1] ?? '')?.[1]
      if (!path) throw new Error('写入结果没有给出文件路径')
      if (results.length === 4) return { name: 'plugin_manager', input: { action: 'install_bundle', target: dirname(path) } }
      if (results.length === 5) {
        expect(results[4]).toMatch(/application\W+applied/)
        return { name: 'list_models', input: {} }
      }
      expect(results[5]).toContain('image/river/still')
      expect(results[5]).toContain('video/river/motion')
      return 'River 已接入，图片模型是 Still，视频模型是 Motion。\n\n请打开「设置 → 生成模型 → 新增连接」，选择 River 并填入密钥，图片和视频各建一个连接。密钥不要发到对话里。填好后告诉我，我来试生成一张。'
    },
    [ASK.image](results) {
      if (!results.length) return { name: 'canvas_add_nodes', input: { nodes: [{
        nodeType: 'image_generation', title: '雪山', model: 'image/river/still', prompt: '黑白电影质感，云雾绕着雪山',
      }] } }
      if (results.length > 1) return '试生成已提交，结果会显示在画布的「雪山」节点上。'
      const nodeId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?= \[image_generation\])/.exec(results[0] ?? '')?.[0]
      if (!nodeId) throw new Error('新建节点没有返回 ID')
      return { name: 'generate_image', input: { nodeId } }
    },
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

interface ModelPluginRun {
  readonly page: Page
  readonly vendor: Vendor
  readonly received: readonly string[]
  readonly openCanvas: () => Promise<void>
  /** 重启 Host 并重新打开刚才的画布。 */
  readonly restart: () => Promise<Page>
}

/** @param run - 已切换为中文、尚未打开画布的应用。 */
export async function runModelPlugin({ page, vendor, received, openCanvas, restart }: ModelPluginRun) {
  let current = page
  const say = async (text: string, reply: string, approvals = 1) => {
    await current.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
    await sendMessage(current.locator('main[data-mode] aside [data-composer-input][contenteditable=true]'), text)
    for (let i = 0; i < approvals; i++) await approveSpend(current)
    await expect(current.getByText(reply).last()).toBeVisible()
  }
  const node = (kind: 'image' | 'video') => current.locator(`.react-flow__node-${kind}_generation`)
  const composer = () => current.getByTestId('generation-composer')
  const checkModel = async (available: boolean) => {
    await node('image').click()
    await expect(composer().getByTestId('inspector-model-unavailable')).toHaveCount(available ? 0 : 1)
    await expect(node('image').locator('img')).toBeVisible()
    await expect(node('video').locator('video')).toBeVisible()
  }

  await openCanvas()
  await say(apiDocument(vendor.baseUrl), '密钥不要发到对话里')
  await captureThemes(current, 'ext-5-installed')

  const settings = await openModelsSettings(current)
  for (const use of [/^图片/, /^视频/]) {
    await settings.getByRole('button', { name: '新增连接' }).first().click()
    const dialog = current.getByRole('dialog', { name: '新增连接' })
    await dialog.getByRole('radio', { name: use }).click()
    await dialog.getByRole('button', { name: '继续' }).click()
    await dialog.getByRole('radio', { name: /^River/ }).click()
    if (String(use).includes('图片')) await captureThemes(current, 'ext-5-vendor')
    await dialog.getByRole('button', { name: '继续' }).click()
    await dialog.getByLabel('API 密钥', { exact: true }).fill(RIVER_KEY)
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await expect(dialog.getByTestId('connection-test-result')).toContainText('可用，地址和密钥都已通过检查')
    if (String(use).includes('图片')) await captureThemes(current, 'ext-5-tested')
    await closeConnectionResult(dialog)
  }
  await expect(connectionCard(current, /^River/)).toHaveCount(2)
  expect(vendor.submissions).toHaveLength(0)
  await current.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  await say(ASK.image, '试生成已提交')
  await expect(node('image').locator('img')).toBeVisible()
  await captureThemes(current, 'ext-5-image')

  await current.getByRole('button', { name: '新建节点' }).click()
  await current.getByRole('menuitem', { name: '生成视频' }).click()
  await node('video').click()
  await composer().getByRole('button', { name: '模型', exact: true }).click()
  await composer().locator('[data-model-key="video/river/motion"]').click()
  await composer().getByRole('textbox', { name: '提示词' }).fill('镜头缓缓推向雪山，云雾散开')
  await composer().getByTestId('node-run-button').click()
  await expect.poll(() => vendor.polled.length).toBeGreaterThan(0)
  await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')

  // 厂商已受理、尚未完成时重启。之后用原任务号取回，不再次提交。
  current = await restart()
  await expect(node('video').getByTestId('node-run-bar')).toContainText('生成中')
  vendor.finishVideo()
  await expect(node('video').locator('video')).toBeVisible()
  await current.getByRole('button', { name: '适应视图' }).click()
  await captureThemes(current, 'ext-5-video')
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
  await captureThemes(current, 'ext-5-removed')
  await openModelsSettings(current)
  const cards = connectionCard(current, /^River/)
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText('••••test')
  await expect(cards.first()).toContainText('模型不可用')

  expect(vendor.submissions).toHaveLength(2)
  expect(received.length).toBeGreaterThan(0)
  expect(received.join('\n')).not.toContain(RIVER_KEY)
}
