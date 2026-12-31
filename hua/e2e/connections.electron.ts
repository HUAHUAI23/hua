/** 新增连接向导在产品 profile 中的验收：从没有连接开始，只填密钥保存，画布随即可以选用对应模型。 */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { addImageConnection, closeConnectionResult, connectionCard, openModelsSettings } from './helpers/product-ui.ts'
import { captureThemes } from './helpers/creation.ts'
import { stubSafeStorage } from './helpers/safe-storage.ts'

const apiKey = 'e2e-connection-key-1234'

test('桌面版提示单独选择数据目录，不改写浏览器凭据并保留输入', async () => {
  const ciphertext = Buffer.from('HUA-WEB-1\n' + 'x'.repeat(64))
  const source = 'v1:file:' + 'a'.repeat(64)
  await withApp(async ({ page, home, electron }) => {
    await stubSafeStorage(electron())
    const settings = await openModelsSettings(page)
    await settings.getByRole('button', { name: /^(Add connection|新增连接)$/ }).first().click()
    const dialog = page.getByRole('dialog', { name: /^(Add connection|新增连接)$/ })
    const next = dialog.getByRole('button', { name: /^(Continue|继续)$/ })
    await dialog.getByRole('radio', { name: /^(Images|图片)/ }).click()
    await next.click()
    await dialog.getByRole('radio', { name: /^Volcengine/ }).click()
    await next.click()
    const key = dialog.getByLabel(/^(API key|API 密钥)$/)
    await key.fill(apiKey)
    await dialog.getByRole('button', { name: /^(Save connection|保存连接)$/ }).click()
    await expect(dialog.getByRole('alert')).toContainText(/由浏览器版保存，请在本版本使用单独的数据目录|browser app saved the keys.*separate data directory/u)
    await expect(key).toHaveValue(apiKey)
    expect(await readFile(join(home, 'credentials.enc'))).toEqual(ciphertext)
    expect(await readFile(join(home, 'credentials.source'), 'utf8')).toBe(source)
  }, {
    imageConnection: false,
    async prepareHome(home) {
      await writeFile(join(home, 'credentials.enc'), ciphertext)
      await writeFile(join(home, 'credentials.source'), source)
    },
  })
})

test('没有连接时新增火山方舟图片连接，只填密钥，画布即可选用 Seedream', async () => {
  test.setTimeout(150_000)
  await withApp(async ({ page, home, electron, openCanvas, resizeWindow }) => {
    await stubSafeStorage(electron())
    await resizeWindow(1440, 900)
    const shot = async (name: string) => {
      await page.screenshot({ path: test.info().outputPath(`connection-${name}.png`), animations: 'disabled' })
    }

    await page.getByRole('button', { name: /^(Settings|设置)$/ }).click()
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    await settings.getByRole('button', { name: /^(General|通用)$/ }).click()
    await settings.getByRole('button', { name: /^English$/ }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await settings.getByRole('button', { name: '生成模型' }).click()
    await expect(settings.getByText('还没有连接。添加自己的密钥后即可开始生成。')).toBeVisible()

    // 全程只用键盘：方向键选择，回车继续。
    await settings.getByRole('button', { name: '新增连接' }).first().click()
    const dialog = page.getByRole('dialog', { name: '新增连接' })
    await expect(dialog.getByRole('radio', { name: /^图片/ })).toBeFocused()
    await shot('use')
    await dialog.getByRole('button', { name: '继续' }).press('Enter')
    await expect(dialog.getByRole('radio', { name: /^OpenAI/ })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('radio', { name: /^Volcengine/ })).toHaveAttribute('aria-checked', 'true')
    await shot('vendor')
    await dialog.getByRole('button', { name: '继续' }).press('Enter')

    const key = dialog.getByLabel('API 密钥', { exact: true })
    await expect(key).toBeFocused()
    await expect(dialog.getByText('密钥由系统钥匙串保护。')).toBeVisible()
    await expect(dialog.locator('a[href="/auth"]')).toHaveCount(0)
    await expect(dialog.getByLabel('地址', { exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: /自定义接口路径/ })).toHaveCount(0)
    await expect(dialog.getByRole('link', { name: '去哪里获取密钥' })).toHaveAttribute('href', /console\.volcengine\.com/)
    await page.keyboard.type(apiKey)
    await shot('details')
    await page.keyboard.press('Enter')

    // 模拟模式不联网，因此结果说明没有检查，而不是报告可用。
    await expect(dialog.getByTestId('connection-test-result')).toHaveText('当前是模拟模式，没有联网检查。')
    await expect(dialog.getByRole('button', { name: '完成' })).toBeFocused()
    await shot('result')
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)

    const card = settings.getByRole('listitem').filter({ has: page.getByRole('heading', { name: /^Volcengine · 火山方舟 · 官方 · 图片$/ }) })
    await expect(card).toContainText('Volcengine · 火山方舟 · 官方 · 图片生成 · ••••1234')
    await expect(card).not.toContainText('占 100%')
    await shot('saved')
    await expect(card).toContainText('未检查密钥')
    await expect(page.locator('body')).not.toContainText(apiKey)
    expect(await readFile(join(home, 'hua.db'))).not.toContain(apiKey)

    // 只改名称不需要密钥。
    await card.getByRole('button', { name: '管理连接' }).click()
    const editing = page.getByRole('dialog', { name: '编辑连接' })
    await editing.getByRole('button', { name: /^高级设置/ }).click()
    await expect(editing.getByLabel('权重')).toHaveCount(0)
    await shot('advanced')
    await editing.getByLabel('连接名称').fill('我的方舟')
    await editing.getByRole('button', { name: '保存连接' }).click()
    await editing.getByRole('button', { name: '完成' }).click()
    await expect(settings.getByRole('heading', { name: '我的方舟', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)

    await openCanvas()
    await page.getByRole('button', { name: '新建节点' }).click()
    await page.getByRole('menuitem', { name: '生成图片' }).click()
    await page.locator('.react-flow__node-image_generation').click()
    const composer = page.getByTestId('generation-composer')
    const missing = composer.getByTestId('inspector-no-connection')
    const choose = async (model: string) => {
      await composer.getByRole('button', { name: '模型', exact: true }).click()
      await composer.locator(`[data-model-key="${model}"]`).click()
      await expect(composer.getByRole('button', { name: '模型', exact: true })).toBeEnabled()
    }
    // 新节点默认使用有连接的模型；没有连接的厂商仍然提示缺少连接。
    await expect(composer.getByRole('button', { name: '模型', exact: true })).toContainText('Seedream')
    await expect(missing).toHaveCount(0)
    await choose('image/google/imagen-4.0-generate-001')
    await expect(missing).toBeVisible()
    await choose('image/volcengine/doubao-seedream-5-5-261028')
    await expect(missing).toHaveCount(0)
    await shot('canvas')
  }, { imageConnection: false })
})

test('中转测试失败后返回编辑，自动测试只把密钥发给当前地址', async () => {
  const requests: [string, string | undefined, string | undefined][] = []
  const relay = (name: string) => createServer((req, res) => {
    requests.push([name, req.url, req.headers.authorization])
    if (req.url === '/offline/models') req.socket.destroy()
    else res.writeHead(403).end()
  })
  await using first = relay('A')
  await using second = relay('B')
  const start = async (server: typeof first) => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing relay port')
    return 'http://127.0.0.1:' + address.port
  }
  const a = await start(first)
  const b = await start(second)
  await withApp(async ({ page }) => {
    await openModelsSettings(page)
    const created = await addImageConnection(page, { vendor: /^Volcengine/, relayUrl: a + '/first', apiKey, name: 'Relay A' })
    await closeConnectionResult(created)
    await connectionCard(page, 'Relay A').getByRole('button', { name: 'Manage', exact: true }).click()
    const dialog = page.getByTestId('connection-dialog')
    const address = dialog.getByLabel('Address', { exact: true })
    const key = dialog.getByLabel('API key', { exact: true })
    const save = dialog.getByRole('button', { name: 'Save connection' })
    const edit = dialog.getByRole('button', { name: 'Go back and edit' })
    const result = dialog.getByTestId('connection-test-result')
    const replacement = 'e2e-connection-key-9012'
    await address.fill(a + '/first/' + apiKey.replace('-', '%2d'))
    await key.fill(replacement)
    await save.click()
    await expect(dialog.getByText('Remove the API key from the address or endpoint path.', { exact: false })).toBeVisible()
    await expect(key).toHaveValue(replacement)
    await address.fill(a + '/offline')
    await save.click()
    await expect(result).toContainText('/offline/models')
    await expect(result).not.toContainText('HTTP')
    await edit.click()
    await expect(address).toHaveValue(a + '/offline')
    await key.fill(apiKey)
    await address.fill(a + '/first')
    await save.click()
    await expect(result).toContainText('/first/models · HTTP 403')
    await edit.click()
    await key.fill(replacement)
    await address.fill(b + '/second')
    await expect(key).toHaveValue('')
    await key.fill('e2e-connection-key-5678')
    await save.click()
    await edit.click()
    await expect(key).toHaveValue('')
    await expect(key).toHaveAttribute('placeholder', /5678$/u)
    await address.fill(a + '/first')
    await save.click()
    await expect(dialog.getByText('Enter the API key again to change the address.')).toBeVisible()
    await key.fill(apiKey)
    await save.click()
    for (const prefix of ['/other', '/first']) {
      await edit.click()
      await address.fill(a + prefix)
      await save.click()
    }
    await closeConnectionResult(dialog)
    expect(requests).toEqual([
      ['A', '/first/models', 'Bearer ' + apiKey],
      ['A', '/offline/models', 'Bearer ' + replacement],
      ['A', '/first/models', 'Bearer ' + apiKey],
      ['B', '/second/models', 'Bearer e2e-connection-key-5678'],
      ['A', '/first/models', 'Bearer ' + apiKey],
      ['A', '/other/models', 'Bearer ' + apiKey],
      ['A', '/first/models', 'Bearer ' + apiKey],
    ])
  }, { models: 'product', imageConnection: false })
})

test('火山方舟视频连接的素材备案说明、空密钥和更多设置', async () => {
  await withApp(async ({ page, electron, resizeWindow }) => {
    await stubSafeStorage(electron())
    await resizeWindow(1440, 900)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await settings.getByRole('button', { name: '生成模型' }).click()
    await settings.getByRole('button', { name: '新增连接' }).first().click()
    const dialog = page.getByTestId('connection-dialog')
    const next = dialog.getByRole('button', { name: '继续' })
    await dialog.getByRole('radio', { name: /^视频/ }).click()
    await next.click()
    await dialog.getByRole('radio', { name: /^Volcengine/ }).click()
    await next.click()
    await dialog.getByLabel('API 密钥', { exact: true }).fill(apiKey)
    await page.keyboard.press('Enter')
    await closeConnectionResult(dialog)
    await settings.getByText('素材备案 · 未配置').click()
    await expect(settings.getByText(/仅支持虚拟人像库/)).toBeVisible()
    await expect(settings.getByLabel('访问密钥 ID', { exact: true })).toHaveValue('')
    await expect(settings.getByLabel('访问密钥 Secret', { exact: true })).toHaveValue('')
    await expect(settings.getByLabel('地域', { exact: true })).toBeHidden()
    await settings.getByText('更多设置', { exact: true }).click()
    await expect(settings.getByLabel('地域', { exact: true })).toHaveValue('cn-beijing')
    await expect(settings.getByLabel('与视频 API Key 一致的项目')).toHaveValue('default')
    await expect(settings.getByLabel('中转桶名称', { exact: true })).toHaveValue('auto')
    await expect(settings.getByText('填 auto 自动查找', { exact: true })).toBeVisible()
    const consent = settings.getByLabel('没有可用的桶时', { exact: true })
    await expect(consent).toContainText('不新建')
    await consent.click()
    await expect(page.getByRole('menuitem', { name: '新建私有桶' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings.getByText(/新建私有桶将产生存储和流量费用/)).toBeVisible()
    await expect(settings.getByRole('button', { name: '检查并保存' })).toBeDisabled()
    await settings.getByText('素材备案 · 未配置').evaluate(el => { el.scrollIntoView({ block: 'start' }) })
    await captureThemes(page, 'volcengine-review')
  }, { imageConnection: false })
})

test('视频中转预览、保存和重新编辑路径，换域名需要重新填写密钥', async () => {
  await withApp(async ({ page, electron, resizeWindow }) => {
    await stubSafeStorage(electron())
    await resizeWindow(1440, 900)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await settings.getByRole('button', { name: '生成模型' }).click()
    await settings.getByRole('button', { name: '新增连接' }).first().click()
    const dialog = page.getByTestId('connection-dialog')
    const next = dialog.getByRole('button', { name: '继续' })
    await dialog.getByRole('radio', { name: /^视频/ }).click()
    await next.click()
    await dialog.getByRole('radio', { name: /^Volcengine/ }).click()
    await next.click()
    await dialog.getByLabel('API 密钥', { exact: true }).fill('official-only')
    await dialog.getByRole('radio', { name: /^中转站/ }).click()
    await expect(dialog.getByLabel('API 密钥', { exact: true })).toHaveValue('')
    const address = dialog.getByLabel('地址', { exact: true })
    const base = 'https://relay.example.com/api/v3'
    await address.fill(base)
    const expand = dialog.getByRole('button', { name: /^自定义接口路径/ })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expand.click()
    const submit = dialog.getByLabel('提交视频路径')
    const query = dialog.getByLabel('查询视频路径')
    await submit.fill('/v2/video/tasks')
    await expect(query).toHaveValue('/v2/video/tasks/{id}')
    await query.fill('/v2/status/{id}')
    await expect(dialog.getByText('https://relay.example.com/v2/status/{id}')).toBeVisible()
    await dialog.getByLabel('API 密钥', { exact: true }).fill(apiKey)
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await closeConnectionResult(dialog)
    await connectionCard(page, /relay\.example\.com/).getByRole('button', { name: '管理连接' }).click()
    await expect(address).toHaveValue(base)
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expand.click()
    await expect(submit).toHaveValue('/v2/video/tasks')
    await expect(query).toHaveValue('/v2/status/{id}')
    await dialog.getByRole('button', { name: /^高级设置/ }).scrollIntoViewIfNeeded()
    await captureThemes(page, 'relay-paths')
    await resizeWindow(1024, 700)
    const longPath = '/v2/' + 'video'.repeat(48) + '/{id}'
    await query.fill(longPath)
    const preview = dialog.getByText('https://relay.example.com' + longPath, { exact: true })
    await expect(preview).toBeVisible()
    expect(await preview.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(dialog.getByRole('button', { name: '保存连接' })).toBeInViewport()
    await address.fill('https://other.example.com')
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await expect(dialog.getByText('改地址需要重新填写密钥。')).toBeVisible()
    await address.fill(base)
    await query.fill('/v2/video/status/{id}')
    await dialog.getByRole('button', { name: '保存连接' }).click()
    await closeConnectionResult(dialog)
  }, { imageConnection: false })
})

// 安装包验收用同一组操作保存密钥。
test('用向导保存的密钥在重启后仍显示已配置', async () => {
  test.setTimeout(150_000)
  await withApp(async ({ page, electron, restart }) => {
    await stubSafeStorage(electron())
    await page.getByRole('button', { name: /^(New session|新建会话)$/ }).last().click()
    const draft = page.locator('[data-composer-input][contenteditable=true]')
    const choose = page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u })
    await expect(draft.or(choose).first()).toBeVisible()
    if (!await draft.isVisible()) {
      await choose.click()
      await page.getByRole('menuitem', { name: /^(Default workspace|默认工作区)$/u }).click()
    }
    await draft.fill('画一幅雨后山茶花')
    await openModelsSettings(page)
    const dialog = await addImageConnection(page, { vendor: /^Volcengine/, apiKey, name: '验收连接' })
    await closeConnectionResult(dialog)
    await expect(connectionCard(page, '验收连接')).toContainText('••••1234')

    await page.keyboard.press('Escape')
    await expect(draft).toHaveText('画一幅雨后山茶花')
    const reopened = await restart()
    await stubSafeStorage(electron())
    await openModelsSettings(reopened)
    await expect(connectionCard(reopened, '验收连接')).toContainText('••••1234')
  }, { imageConnection: false })
})

test('命令行密钥授权默认关闭，两页共用且重启后仍可撤销', async () => {
  test.setTimeout(150_000)
  await withApp(async ({ page, home, electron, resizeWindow, restart }) => {
    const prepareStorage = async () => {
      await stubSafeStorage(electron())
      await electron().evaluate(({ safeStorage }) => {
        safeStorage.isAsyncEncryptionAvailable = async () => true
        safeStorage.encryptStringAsync = async value => safeStorage.encryptString(value)
        safeStorage.decryptStringAsync = async bytes => ({ result: safeStorage.decryptString(bytes), shouldReEncrypt: false })
      })
    }
    const name = /^(Allow the command line to use saved keys|允许命令行使用已保存的密钥)$/u
    const grant = join(home, 'cli-credentials.grant')
    await prepareStorage()
    await resizeWindow(1024, 700)
    const settings = await openModelsSettings(page)
    const toggle = settings.getByRole('switch', { name })
    await expect(toggle).toBeEnabled()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toHaveAccessibleDescription(/other programs running under your system account|同一系统用户的其他程序/u)
    await expect(readFile(grant)).rejects.toMatchObject({ code: 'ENOENT' })
    await toggle.focus()
    await captureThemes(page, 'cli-disabled')
    await toggle.press('Space')
    await expect(toggle).toBeChecked()
    expect((await readFile(grant)).includes('hua-cli-credentials')).toBe(false)
    await settings.getByRole('button', { name: /^(Assistant models|助手模型)$/u }).click()
    await expect(toggle).toBeChecked()
    await captureThemes(page, 'cli-enabled')
    await page.keyboard.press('Escape')
    const reopened = await restart()
    await prepareStorage()
    const next = await openModelsSettings(reopened)
    const saved = next.getByRole('switch', { name })
    await expect(saved).toBeChecked()
    await electron().evaluate(({ safeStorage }) => { safeStorage.isAsyncEncryptionAvailable = async () => false })
    await saved.click()
    await expect(saved).not.toBeChecked()
    await expect(readFile(grant)).rejects.toMatchObject({ code: 'ENOENT' })
    await saved.click()
    await expect(next.getByRole('alert')).toContainText(/Unlock your system keychain|解锁系统钥匙串/u)
    await next.getByRole('button', { name: /^(Revoke access|撤销授权)$/u }).click()
    await expect(saved).toBeEnabled()
    await expect(saved).not.toBeChecked()
  }, { imageConnection: false })
})
