/** 在真实桌面装配中验证插件的即时启停和重启恢复。 */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { approveSpend } from './helpers/approval.ts'
import { captureThemes, sendMessage, useChinese } from './helpers/creation.ts'
import { closeConnectionResult, connectionCard, openModelsSettings } from './helpers/product-ui.ts'
import { stubSafeStorage } from './helpers/safe-storage.ts'

const example = join(import.meta.dirname, '../packages/agent/skills/hua-plugin/example')
const modelTemplate = join(import.meta.dirname, '../packages/agent/skills/model-plugin/template')
const plugin = '@local/hua-quick-shot'
const composer = '[data-composer-input][contenteditable=true]'

/** 模型只执行最近一条消息中写明的工具调用，并记录每次请求对应的消息编号、工具与结果。 */
function scriptedModel() {
  const requests: { turn?: string; tools: readonly string[]; result?: string }[] = []
  return {
    requests,
    llm: ({ apiKey }: { apiKey: string }) => createScriptedLlmServer({ apiKey }, (blocks, tools) => {
      if (!tools.length) return '插件'
      const command = /^(?:CHECK|CALL (\w+) (\{.*\})) #(\d+)/
      const from = blocks.findLastIndex(block => block.type === 'text' && command.test(block.text ?? ''))
      const result = blocks.slice(from + 1).find(block => block.type === 'tool_result')
      const [, tool, args, turn] = command.exec(blocks[from]?.text ?? '') ?? []
      requests.push({ tools, ...(turn && { turn }), ...(result && { result: JSON.stringify(result.content) }) })
      return tool && args && !result ? { name: tool, input: JSON.parse(args) } : '本轮结束'
    }),
  }
}

type App = Parameters<Parameters<typeof withApp>[0]>[0]

/** 按验收尺寸保存完整窗口：1440×900 亮暗，1024×700 亮色。 */
async function captureWindow(app: App, name: string) {
  await captureThemes(app.page, `ext-4-${name}-1440`)
  await app.resizeWindow(1024, 700)
  await app.page.screenshot({ animations: 'disabled', path: test.info().outputPath(`ext-4-${name}-1024-light.png`) })
  await app.resizeWindow(1440, 900)
}

function driver({ page }: App, model: ReturnType<typeof scriptedModel>) {
  const input = page.locator(composer)
  let turns = 0
  return {
    input,
    async newSession() {
      // 首次启动会在默认工作区建一个空会话；在它出现前点击会取消创建，停在「选择工作区」。
      await expect(page.locator('[data-row-key^="session:"]').first()).toBeVisible()
      await page.getByRole('button', { name: 'New session', exact: true }).last().click()
      await expect(page.getByText('What would you like to create today?', { exact: true })).toBeVisible()
    },
    /** 发送一条消息，返回回答它的请求；工具调用返回带结果的那次。生成完成后的唤醒会另外增加请求，不能按次数等待。 */
    async send(text: string, beforeResult?: () => Promise<void>) {
      const turn = String(++turns)
      const answer = () => model.requests.find(request => request.turn === turn && (text === 'CHECK' || request.result !== undefined))
      await sendMessage(input, `${text} #${turn}`)
      await beforeResult?.()
      await expect.poll(answer).toBeDefined()
      return answer()!
    },
    async manage(action: string, args: object) {
      await this.newSession()
      const { result } = await this.send(`CALL plugin_manager ${JSON.stringify({ action, ...args })}`, () => approveSpend(page))
      return result
    },
  }
}

test('助手安装插件后立即可用，停用、启用和卸载不需要重启', () => checkLivePlugin())
test('插件与内置条目共用 hua-hello ID 时，安装、停用、启用和卸载立即切换工具和界面', () => checkLivePlugin('hua-hello'))

async function checkLivePlugin(rowId?: string) {
  const model = scriptedModel()
  await withApp(async (app) => {
    const { page, home } = app
    const chat = driver(app, model)
    const source = join(home, 'quick-shot')
    await cp(example, source, { recursive: true })
    if (rowId) {
      await writeFile(join(source, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: rowId, name: plugin }] }]))
    }
    const marker = page.locator('[data-hua-quick-shot]')
    const expectPlugin = async (available: boolean) => {
      // 已打开的页面和新会话都要更新。
      await expect(marker).toHaveCount(available ? 1 : 0)
      await chat.newSession()
      expect((await chat.send('CHECK')).tools.includes('quick_shot')).toBe(available)
      await expect(marker).toHaveCount(available ? 1 : 0)
    }
    const apply = async (action: string, args: object) => {
      expect(await chat.manage(action, args)).toMatch(/application\W+applied/)
    }
    await expectPlugin(false)
    await apply('install_bundle', { target: source })
    await expectPlugin(true)
    await page.screenshot({ path: test.info().outputPath('installed.png') })
    await apply('set_bundle', { target: plugin, enabled: false })
    await expectPlugin(false)
    await apply('set_bundle', { target: plugin, enabled: true })
    await expectPlugin(true)
    await apply('remove_bundle', { target: plugin })
    await expectPlugin(false)
  }, { llm: model.llm })
}

test('插件页分别启停内置图片和视频厂商，重启保留开关', async () => {
  test.setTimeout(180_000)
  await withApp(async app => {
    const open = async (page: Page) => {
      await page.getByRole('button', { name: '插件', exact: true }).first().click()
      await page.locator('[data-plugin-item="hua-generation-vendors"]').getByRole('button').click()
      return page.locator('[data-plugin-item-detail="hua-generation-vendors"]')
    }
    const shots = async (name: string) => {
      await app.resizeWindow(1440, 900)
      await captureThemes(app.page, `plg-ui-1-${name}-1440`)
      await app.resizeWindow(800, 700)
      await captureThemes(app.page, `plg-ui-1-${name}-narrow`)
      await app.resizeWindow(1440, 900)
    }
    await app.resizeWindow(1440, 900)
    await useChinese(app.page)
    const panel = await open(app.page)
    const names = ['OpenAI', 'Google AI Studio', '火山方舟']
    await expect(panel.getByText('提供图片、视频、素材备案 · Seedream · Seedance')).toBeVisible()
    await expect(panel.getByText('未连接')).toHaveCount(3)
    await shots('vendors')

    // 去连接打开生成服务页的新增连接，厂商保持预选。
    await panel.getByRole('button', { name: '去连接 · 火山方舟' }).click()
    const dialog = app.page.getByTestId('connection-dialog')
    await expect(dialog.getByRole('heading', { name: '火山引擎' })).toBeVisible()
    await dialog.getByLabel('API 密钥', { exact: true }).fill('test-key')
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await closeConnectionResult(dialog)
    await app.page.keyboard.press('Escape')
    await expect(panel.getByText('已有 2 个连接')).toBeVisible()

    await panel.getByRole('button', { name: '管理连接 · 火山方舟' }).click()
    await expect(app.page.getByRole('dialog').locator('li:focus')).toContainText('火山方舟')
    await app.page.keyboard.press('Escape')
    await expect(app.page.getByRole('dialog')).toHaveCount(0)

    for (const name of names) {
      const toggle = panel.getByRole('switch', { name })
      await expect(toggle).toBeChecked()
      await toggle.click()
      await expect(toggle).not.toBeChecked()
    }
    await shots('vendors-off')
    await app.restart()
    await app.resizeWindow(1440, 900)
    const reopened = await open(app.page)
    // 停用状态下仍显示声明与已有连接。
    await expect(reopened.getByText('提供图片、视频、素材备案 · Seedream · Seedance')).toBeVisible()
    await expect(reopened.getByText('已有 2 个连接')).toBeVisible()
    // 停用且没有连接时先启用，再打开这个厂商的新增连接。
    await reopened.getByRole('button', { name: '启用并连接 · OpenAI' }).click()
    const added = app.page.getByTestId('connection-dialog')
    await expect(added).toContainText('OpenAI')
    await expect(added.getByRole('button', { name: '保存连接' })).toBeVisible()
    await app.page.keyboard.press('Escape')
    await app.page.keyboard.press('Escape')
    await expect(app.page.getByRole('dialog')).toHaveCount(0)
    await expect(reopened.getByRole('switch', { name: 'OpenAI' })).toBeChecked()
    for (const name of names.slice(1)) {
      const toggle = reopened.getByRole('switch', { name })
      await expect(toggle).not.toBeChecked()
      await toggle.click()
      await expect(toggle).toBeChecked()
    }
  }, { models: 'product', imageConnection: false })
})

test('生成厂商插件可即时启停，未提供测试和报价仍可保存连接并选择模型', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel()
  await withApp(async app => {
    const { page, home } = app
    const chat = driver(app, model)
    const source = join(home, 'generation-vendor')
    await cp(modelTemplate, source, { recursive: true })
    const entry = join(source, 'index.js')
    const template = await readFile(entry, 'utf8')
    const untested = template.replace('    probe,\n', '')
    expect(untested).not.toBe(template)
    await writeFile(entry, untested)
    expect(await chat.manage('install_bundle', { target: source })).toMatch(/application\W+applied/)
    const models = async () => {
      await chat.newSession()
      return (await chat.send('CALL list_models {"kind":"video"}')).result
    }
    const target = '@local/river-generation'
    expect(await models()).toContain('video/river/motion')
    await chat.manage('set_bundle', { target, enabled: false })
    expect(await models()).not.toContain('video/river/motion')
    await chat.manage('set_bundle', { target, enabled: true })
    expect(await models()).toContain('video/river/motion')
    await stubSafeStorage(app.electron())
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    const settings = await openModelsSettings(page)
    await settings.getByRole('button', { name: '添加服务' }).first().click()
    const dialog = page.getByTestId('connection-dialog')
    await expect(dialog.getByRole('radio', { name: /^OpenAI/ })).toBeVisible()
    const river = dialog.getByRole('radio', { name: /^River/ })
    await expect(river.locator('img')).toBeVisible()
    await river.click()
    await captureThemes(page, 'ext-2-vendor')
    await dialog.getByRole('button', { name: '继续' }).click()
    await expect(dialog.getByRole('link', { name: '去哪里获取密钥' })).toHaveAttribute('href', 'https://river.example/keys')
    await dialog.getByLabel('API 密钥', { exact: true }).fill('river-local-example-0000000000000000test')
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await expect(dialog.getByTestId('connection-test-result')).toHaveText('此服务不支持测试')
    await captureThemes(page, 'ext-2-test')
    await dialog.getByRole('button', { name: '完成' }).click()
    await settings.getByRole('button', { name: /^River/ }).click()
    await settings.getByRole('button', { name: '高级设置', exact: true }).click()
    const checkUnsupported = async (view: typeof page) => {
      const card = connectionCard(view, /^River/)
      await expect(card.getByText('此服务不支持测试', { exact: true })).toHaveCount(2)
      await expect(card.getByRole('button', { name: '测试连接' })).toHaveCount(0)
    }
    await checkUnsupported(page)
    await captureThemes(page, 'river')
    await settings.getByRole('button', { name: '生成服务', exact: true }).last().click()
    await settings.getByRole('button', { name: /模型清单/ }).click()
    const search = settings.getByRole('searchbox', { name: '按名称搜索模型…' })
    await search.fill('River')
    for (const name of ['Still · River', 'Motion · River']) {
      const row = settings.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) })
      await expect(row).toBeVisible()
      await expect(row).toContainText('价格未知')
      await expect(row).not.toContainText('UNPRICED')
      await row.scrollIntoViewIfNeeded()
    }
    await captureThemes(page, 'ext-2-catalog')
    await settings.getByRole('button', { name: '清除搜索' }).click()
    await expect(search).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await app.openCanvas()
    await page.getByRole('button', { name: '新建节点' }).click()
    await page.getByRole('menuitem', { name: '生成图片' }).click()
    await page.locator('.react-flow__node-image_generation').click()
    const composer = page.getByTestId('generation-composer')
    await expect(composer.getByRole('button', { name: '模型', exact: true })).toContainText('Still')
    await composer.getByRole('textbox', { name: '提示词' }).fill('水面映出山谷的晨光')
    await expect(composer.getByText('价格未知')).toBeVisible()
    await expect(composer.getByTestId('node-run-button')).toBeEnabled()
    await captureThemes(page, 'ext-2-price')
    const gaps = await composer.getByText('价格未知').evaluate(label => {
      const button = label.parentElement!.querySelector('button[data-testid="node-run-button"]')!
      const gap = () => {
        const price = label.getBoundingClientRect()
        const run = button.getBoundingClientRect()
        return Math.max(run.left - price.right, run.top - price.bottom)
      }
      const original = label.textContent
      const unknown = gap()
      label.textContent = '预计 12345678901234567890.123456 USD'
      const amount = gap()
      label.textContent = original
      return { unknown, amount }
    })
    expect(gaps.unknown).toBeGreaterThanOrEqual(8)
    expect(gaps.amount).toBeGreaterThanOrEqual(8)

    const reopened = await app.restart()
    await stubSafeStorage(app.electron())
    const saved = await openModelsSettings(reopened)
    await saved.getByRole('button', { name: /^River/ }).click()
    await saved.getByRole('button', { name: '高级设置', exact: true }).click()
    await expect(connectionCard(reopened, /^River/).first()).toContainText('••••test')
    await checkUnsupported(reopened)
    await saved.getByRole('button', { name: '生成服务', exact: true }).last().click()
    await saved.getByRole('button', { name: /添加服务|Add service/ }).first().click()
    const add = reopened.getByTestId('connection-dialog')
    await expect(add.getByRole('radio', { name: /^River/ })).toBeVisible()
  }, { llm: model.llm, imageConnection: false })
})

test('停用生成厂商插件后保留成片、连接和密钥，暂停任务并提示换模型，重新启用后继续', async () => {
  test.setTimeout(240_000)
  const model = scriptedModel()
  await withApp(async app => {
    const { page, home } = app
    const chat = driver(app, model)
    const source = join(home, 'generation-vendor')
    await cp(modelTemplate, source, { recursive: true })
    // 回放环境不联网。图片立即返回，视频受理后一直生成，每次提交记一行。
    const entry = join(source, 'index.js')
    const submitted = join(home, 'river-submitted.txt')
    const picture = `data:image/png;base64,${(await readFile(join(import.meta.dirname, 'ext-4/river-mountain.png'))).toString('base64')}`
    const original = await readFile(entry, 'utf8')
    const offline = original.replace(/async function request\([\s\S]*?\n\}\n/, () => `async function request(context, path, body) {
  if (body) (await import('node:fs')).appendFileSync(${JSON.stringify(submitted)}, path + '\\n')
  return path === '/images' ? { url: ${JSON.stringify(picture)} } : { id: 'river-shot', status: 'running' }
}
`)
    expect(offline).not.toBe(original)
    await writeFile(entry, offline)
    const target = '@local/river-generation'
    expect(await chat.manage('install_bundle', { target: source })).toMatch(/application\W+applied/)
    await stubSafeStorage(app.electron())
    await app.resizeWindow(1440, 900)
    await useChinese(page)

    const settings = await openModelsSettings(page)
    await settings.getByRole('button', { name: '添加服务' }).first().click()
    const dialog = page.getByTestId('connection-dialog')
    await dialog.getByRole('radio', { name: /^River/ }).click()
    await dialog.getByRole('button', { name: '继续' }).click()
    await dialog.getByLabel('API 密钥', { exact: true }).fill('river-local-example-0000000000000000test')
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await expect(dialog.getByTestId('connection-test-result')).toBeVisible()
    await closeConnectionResult(dialog)
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)

    await page.getByRole('button', { name: '插件', exact: true }).click()
    await page.getByRole('button', { name: '添加插件' }).first().click()
    await expect(page.getByRole('note')).toContainText('插件可访问本机文件和已保存的密钥')
    await captureWindow(app, 'install')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('note')).toHaveCount(0)

    await app.openCanvas()
    const composer = page.getByTestId('generation-composer')
    const generate = async (kind: 'image' | 'video', prompt: string) => {
      await page.getByRole('button', { name: '新建节点' }).click()
      await page.getByRole('menuitem', { name: kind === 'image' ? '生成图片' : '生成视频' }).click()
      const node = page.locator(`.react-flow__node-${kind}_generation`)
      await node.click()
      await composer.getByRole('button', { name: '模型', exact: true }).click()
      await composer.locator(`[data-model-key="${kind}/river/${kind === 'image' ? 'still' : 'motion'}"]`).click()
      await composer.getByRole('textbox', { name: '提示词' }).fill(prompt)
      await composer.getByTestId('node-run-button').click()
      return node
    }
    const image = await generate('image', '黑白电影质感，云雾绕着雪山，山脚是一片针叶林')
    await expect(image.locator('img')).toBeVisible()
    const box = (await image.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x - box.width / 2 - 120, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    const video = await generate('video', '镜头缓缓推向雪山，云雾散开')
    await expect(video.getByTestId('node-run-bar')).toContainText('生成中')
    const pausedText = '模型不可用，任务已暂停'
    await expect(video).not.toContainText(pausedText)

    // 画布收起了侧栏，直接在旁边的对话里操作插件。
    const setPlugin = async (current: Page, enabled: boolean) => {
      model.requests.length = 0
      // 画布缩放和节点位置会改变可点击的空白区域，直接移除对话引用。
      const reference = current.getByRole('button', { name: '取消引用' })
      if (await reference.isVisible()) await reference.click()
      await expect(reference).toHaveCount(0)
      const { result } = await driver({ ...app, page: current }, model)
        .send(`CALL plugin_manager ${JSON.stringify({ action: 'set_bundle', target, enabled })}`, () => approveSpend(current))
      expect(result).toMatch(/application\W+applied/)
    }
    await setPlugin(page, false)
    await expect(video.getByTestId('node-run-bar')).toContainText(pausedText)
    await expect(video.getByTestId('node-run-bar')).toContainText('厂商仍可能计费')
    await page.getByRole('button', { name: '放大画布' }).click()
    await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
    await page.getByRole('button', { name: '适应视图' }).click()
    await expect(image.locator('img')).toBeVisible()
    await image.click()
    await expect(composer.getByTestId('inspector-model-unavailable')).toBeVisible()
    await expect(composer.getByTestId('node-run-button')).toBeDisabled()
    await captureWindow(app, 'canvas')
    await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
    await page.getByRole('button', { name: '已暂停 1' }).click()
    await expect(page.locator('[data-task-status=running]')).toContainText(pausedText)
    await expect(page.locator('[data-task-status=running]')).toContainText('厂商仍可能计费')
    await expect(page.locator('[data-task-status=running]').getByRole('button', { name: '停止跟踪' })).toBeVisible()
    await captureWindow(app, 'tasks')
    await page.getByRole('button', { name: '关闭任务列表' }).click()

    // 重启后插件仍停用，任务继续暂停，成片和连接仍在。
    const reopened = await app.restart()
    await stubSafeStorage(app.electron())
    await app.resizeWindow(1440, 900)
    await app.reopenCanvas()
    const restored = (kind: string) => reopened.locator(`.react-flow__node-${kind}_generation`)
    await expect(restored('video').getByTestId('node-run-bar')).toContainText(pausedText)
    await expect(restored('image').locator('img')).toBeVisible()
    await reopened.getByRole('button', { name: '适应视图' }).click()
    await restored('image').click()
    const picker = reopened.getByTestId('generation-composer')
    await expect(picker.getByTestId('inspector-model-unavailable')).toBeVisible()
    await picker.getByRole('button', { name: '模型', exact: true }).click()
    await picker.locator('[data-model-key^="image/openai/"]').first().click()
    await expect(picker.getByTestId('inspector-model-unavailable')).toHaveCount(0)
    await expect(picker.getByRole('textbox', { name: '提示词' })).toHaveValue(/云雾绕着雪山/)
    await expect(restored('image').locator('img')).toBeVisible()
    await openModelsSettings(reopened)
    await reopened.getByRole('button', { name: /^River/ }).click()
    await reopened.getByRole('button', { name: '高级设置', exact: true }).click()
    const cards = connectionCard(reopened, /^River/)
    await expect(cards).toHaveCount(2)
    for (const card of await cards.all()) {
      await expect(card).toContainText('••••test')
      await expect(card).toContainText('模型不可用')
      await expect(card.getByRole('button', { name: '测试' })).toHaveCount(0)
    }
    await captureWindow({ ...app, page: reopened }, 'settings')
    await reopened.keyboard.press('Escape')

    // 重新启用后沿用原任务号，不再次提交。
    await setPlugin(reopened, true)
    await expect(restored('video').getByTestId('node-run-bar')).toContainText('生成中')
    await expect(restored('video')).not.toContainText(pausedText)
    expect(await readFile(submitted, 'utf8')).toBe('/images\n/videos\n')

    const again = await openModelsSettings(reopened)
    await again.getByRole('button', { name: /^River/ }).click()
    await again.getByRole('button', { name: '高级设置', exact: true }).click()
    await expect(connectionCard(reopened, /^River/).getByText('模型不可用')).toHaveCount(0)
    await again.getByRole('button', { name: /River.*的更多操作/ }).first().click()
    await reopened.getByRole('menuitem', { name: '删除连接' }).click()
    await reopened.getByRole('button', { name: '确认删除' }).click()
    await expect(connectionCard(reopened, /^River/)).toHaveCount(1)
  }, { llm: model.llm })
})

test('侧栏和「插件」页的创建入口都给出可发送的草稿', async () => {
  const model = scriptedModel()
  await withApp(async (app) => {
    const { page } = app
    const { input } = driver(app, model)
    const create = page.getByRole('menuitem', { name: /Create your (own )?plugin/i })
    const expectDraft = async (name: string) => {
      await expect(input).not.toBeEmpty()
      await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
      await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
      await input.press('Enter')
      await expect.poll(() => model.requests.length).toBeGreaterThan(0)
      expect(model.requests.at(-1)!.tools).toEqual(expect.arrayContaining(['plugin_manager', 'canvas_read']))
      model.requests.length = 0
    }
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await create.click()
    await expectDraft('sidebar-draft')
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.locator('button[aria-haspopup=menu]').filter({ visible: true }).last().click()
    await page.screenshot({ path: test.info().outputPath('plugins-menu.png') })
    await create.click()
    await expectDraft('plugins-draft')
  }, { llm: model.llm })
})

test('启动失败的插件在「插件」页说明原因，可以停用和卸载', async () => {
  const model = scriptedModel()
  await withApp(async (app) => {
    const { page, home } = app
    const source = join(home, 'broken')
    await mkdir(source)
    await writeFile(join(source, 'package.json'), JSON.stringify({
      name: '@local/broken', version: '1.0.0', private: true, type: 'module', exports: './index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(source, 'cordis.patch.yml'), "- insert:\n    - id: broken\n      name: '@local/broken'\n")
    await writeFile(join(source, 'index.js'), "export function apply() { throw new Error('缺少素材目录') }\n")
    const result = await driver(app, model).manage('install_bundle', { target: source })
    expect(result).toMatch(/application\W+failed/)
    expect(result).toContain('缺少素材目录')
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.getByRole('button', { name: 'View @local/broken', exact: true }).click()
    const reason = page.getByText('Reason: 缺少素材目录')
    await expect(reason).toBeVisible()
    // 原因写在组件名称下面，与名称左对齐。
    const row = page.locator('[data-plugin-row]').filter({ has: reason })
    const [title, text] = await Promise.all([row.getByText('@local/broken', { exact: true }).boundingBox(), reason.boundingBox()])
    expect(text!.x).toBeCloseTo(title!.x, 0)
    expect(text!.y).toBeGreaterThan(title!.y + title!.height)
    await page.screenshot({ path: test.info().outputPath('broken-reason.png') })
    const enabled = page.getByRole('switch', { name: 'Enable @local/broken', exact: true })
    await enabled.click()
    await expect(enabled).not.toBeChecked()
    await expect(page.getByText('Reason: 缺少素材目录')).toHaveCount(0)
    await page.getByRole('button', { name: 'Uninstall @local/broken', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Uninstall', exact: true }).click()
    await expect(page.getByText('Built-in plugin settings', { exact: true })).toBeVisible()
    await expect(page.getByText('@local/broken')).toHaveCount(0)
  }, { llm: model.llm })
})

test('模型插件的接口版本不符时不加载并说明原因，改好后可重新安装', async () => {
  const model = scriptedModel()
  await withApp(async app => {
    const { page, home } = app
    const chat = driver(app, model)
    const source = join(home, 'river-generation')
    await cp(modelTemplate, source, { recursive: true })
    const entry = join(source, 'index.js')
    const template = await readFile(entry, 'utf8')
    await writeFile(entry, template.replace('apiVersion: 1', 'apiVersion: 2'))
    const reason = '生成厂商接口版本不兼容：插件使用 2，当前 Hua 支持 1。请更新插件或 Hua'
    const failed = await chat.manage('install_bundle', { target: source })
    expect(failed).toMatch(/application\W+failed/)
    expect(failed).toContain(reason)
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.getByRole('button', { name: 'View @local/river-generation', exact: true }).click()
    await expect(page.getByText(`Reason: ${reason}`)).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('incompatible.png') })

    // 指南要求改好文件后先卸载再安装。
    await writeFile(entry, template)
    const target = '@local/river-generation'
    expect(await chat.manage('remove_bundle', { target })).toMatch(/application\W+applied/)
    expect(await chat.manage('install_bundle', { target: source })).toMatch(/application\W+applied/)
    await chat.newSession()
    expect((await chat.send('CALL list_models {"kind":"video"}')).result).toContain('video/river/motion')
  }, { llm: model.llm })
})

test('插件在当前对话的画布上增加节点，生成前按设置询问或直接提交', async () => {
  const model = scriptedModel()
  await withApp(async (app) => {
    const { page, home, openCanvas } = app
    const chat = driver(app, model)
    const source = join(home, 'quick-shot')
    await cp(example, source, { recursive: true })
    await chat.manage('install_bundle', { target: source })
    await openCanvas()
    const shot = 'CALL quick_shot {"prompt":"雨夜港口","model":"image/openai/gpt-image-1","generate":true}'
    const nodes = page.locator('.react-flow__node-image_generation')
    const asked = await chat.send(shot, async () => {
      await expect(page.getByText('Spend approval required')).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('ask.png') })
      expect(app.requests).toHaveLength(0)
      await approveSpend(page)
    })
    expect(asked.result).toMatch(/画布原有 0 个节点.*并提交生成/)
    await expect(nodes).toHaveCount(1)
    await expect(nodes.locator('img')).toBeVisible()
    await page.getByRole('button', { name: /^Access mode/ }).click()
    await page.getByRole('menuitem', { name: 'Generate directly', exact: true }).click()
    const direct = await chat.send(shot)
    expect(direct.result).toMatch(/画布原有 1 个节点.*并提交生成/)
    await expect(nodes).toHaveCount(2)
    await expect(nodes.locator('img')).toHaveCount(2)
    expect(app.requests).toHaveLength(2)
  }, { llm: model.llm })
})

test('回答中的官方插件推荐不显示卡片，助手建议的界面由后台助手制作，可以撤销和恢复', async () => {
  const official = {
    action: 'enable_official_plugin', title: '搜索旧会话', brief: '查找上周讨论的方案', details: { name: 'official-search' },
  }
  const proposal = {
    action: 'create_personalized_page', title: '拍摄清单', brief: '在输入框下方显示拍摄清单提示。',
    details: { slot: 'sidebar-right', initialContent: '1. 远景' },
  }
  let creatorTools: readonly string[] = []
  await withApp(async (app) => {
    const { page } = app
    const card = page.locator('[data-action="create_personalized_page"]')
    const marker = page.locator('[data-hua-quick-shot]')
    const { input, newSession } = driver(app, scriptedModel())
    await newSession()
    await sendMessage(input, '找一下上周的方案')
    // 卡片在本轮结束时随耗时一起出现。hua 不提供官方插件，既没有推荐卡，也没有只含「暂不需要」的兜底卡。
    await expect(page.getByText(/^Completed in/)).toBeVisible()
    await expect(page.getByText('可以搜索旧会话。', { exact: true })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('official-hidden.png') })
    await expect(page.locator('[data-action-card]')).toHaveCount(0, { timeout: 1_000 })
    await expect(page.getByText('查找上周讨论的方案')).toHaveCount(0)
    await sendMessage(input, '帮我做一个拍摄清单')
    await expect(card).toContainText('拍摄清单')
    await expect(marker).toHaveCount(0)
    await card.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(card.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await expect(marker).toHaveCount(1)
    await page.screenshot({ path: test.info().outputPath('created.png') })
    expect(creatorTools).toEqual(expect.arrayContaining(['canvas_read', 'generate_image', 'structured_output']))
    await card.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(marker).toHaveCount(0)
    await card.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(marker).toHaveCount(1)
  }, {
    llm: ({ apiKey }) => createScriptedLlmServer({ apiKey }, (blocks, tools) => {
      const task = blocks.find(block => block.text?.startsWith('{"task":'))
      const answer = (text: string, fields: object) => `${text}\n\n\`\`\`action-card\n${JSON.stringify(fields)}\n\`\`\``
      if (!task) {
        if (!tools.length) return '拍摄清单'
        return blocks.some(block => block.text?.includes('帮我做一个拍摄清单')) ? answer('好的。', proposal) : answer('可以搜索旧会话。', official)
      }
      creatorTools = tools
      if (blocks.some(block => block.type === 'tool_result')) return { name: 'structured_output', input: { ready: true } }
      const { directory, packageName } = JSON.parse(task.text!) as { directory: string; packageName: string }
      // 后台助手把示例改成预留的包名和条目名。
      return {
        name: 'bash',
        input: {
          description: '写入插件文件',
          command: `cp -r '${example}/.' '${directory}' && cd '${directory}' && sed -i 's#id: hua-quick-shot#id: "${packageName}:page"#; s#@local/hua-quick-shot#${packageName}#' package.json cordis.patch.yml client.js`,
        },
      }
    }),
  })
})
