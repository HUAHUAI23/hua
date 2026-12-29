/** 真实浏览器、正式密码登录和 Host。模型沿用桌面端的本机回放。 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test, type Page } from 'playwright/test'
import { configureByok, mediaImportEnv } from '../fixtures.ts'
import { MOCK_PNG_BASE64 } from '../fixtures/three-shot-media.ts'
import { startAccountCloud } from '../fixtures/account-cloud.ts'
import { captureThemes, dropVideo, useChinese } from '../helpers/creation.ts'
import { editDocument } from '../helpers/documents.ts'
import { generateImage } from '../helpers/product-ui.ts'

const sensitiveField = /refresh_?token|access_?token|device_?code|pkce_?verifier/iu

interface WebCloud {
  origin: string
  catalogKey: string
  publicKey: { kid: string; x: string }
}

async function withWeb(page: Page, run: (requests: unknown[], restarted: boolean, home: string) => Promise<void>, releaseUrl = '', cloud?: WebCloud) {
  const home = await mkdtemp(join(tmpdir(), 'hua-e2e-web-'))
  const password = randomBytes(18).toString('hex')
  try {
    const providers = cloud ? undefined : await configureByok(home)
    try {
      await launch(false)
      if (cloud) await launch(true)
    } finally { await providers?.close() }

    async function launch(restarted: boolean) {
      const host = spawn(process.execPath, [
        '--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--profile', 'hua-web',
        ...(providers ? ['--patch', providers.env.HUA_DESKTOP_MODEL_PATCH] : []), '--no-open', '--port', '0',
      ], {
        cwd: resolve(import.meta.dirname, '../../..'),
        env: { ...process.env, ...providers?.env, ...mediaImportEnv(), HOME: home,
          HUA_WEB_VERSION: '1.2.3', HUA_WEB_RELEASE_URL: releaseUrl,
          HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_CLOUD_ENVIRONMENT: 'development',
          HUA_ACCOUNT_API_BASE_URL: cloud?.origin ?? '', HUA_AI_GATEWAY_BASE_URL: cloud?.origin ?? '',
          HUA_MODEL_MODE: cloud ? 'real' : 'mock',
          HUA_CATALOG_PUBLIC_KEYS: cloud ? JSON.stringify({ [cloud.origin]: [{ kid: 'catalog', x: cloud.catalogKey }] }) : '{}',
          HUA_ENTITLEMENT_PUBLIC_KEYS: cloud ? JSON.stringify({ [cloud.origin]: [cloud.publicKey] }) : '{}' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const closed = once(host, 'close')
      const startup = setTimeout(() => host.kill('SIGKILL'), 60_000)
      let startupError = ''
      host.stderr.setEncoding('utf8').on('data', (chunk: string) => { startupError = (startupError + chunk).slice(-3000) })
      const output = createInterface({ input: host.stdout })
      try {
        for await (const line of output) {
          if (!line.startsWith('hua: ')) continue
          clearTimeout(startup)
          const origin = new URL(line.slice(5)).origin
          await page.goto(origin)
          if (restarted) {
            await page.getByLabel('密码', { exact: true }).fill(password)
            await page.getByRole('button', { name: '登录' }).click()
          } else {
            await page.getByLabel('新密码', { exact: true }).fill(password)
            await page.getByLabel('再次输入新密码').fill(password)
            await page.getByRole('button', { name: '设置密码并进入' }).click()
          }
          await expect(page).toHaveURL(origin + '/')
          await run(providers?.requests ?? [], restarted, home)
          expect(sensitiveField.test(startupError)).toBe(false)
          await page.goto('about:blank')
          return
        }
        throw new Error('浏览器版在公布访问地址前退出\n' + (providers ? startupError.replaceAll(providers.env.HUA_MOCK_API_KEY, '[redacted]') : startupError))
      } finally {
        clearTimeout(startup)
        host.kill()
        const force = setTimeout(() => host.kill('SIGKILL'), 5000)
        try { await closed } finally { clearTimeout(force) }
      }
    }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }) }
}

test('个人浏览器版支持文字创作、原件下载、画布编辑、生成和成片', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    const nav = page.getByRole('navigation', { name: '全局面板' })
    const panel = (name: string) => nav.getByRole('button', { name, exact: true })
    await expect(panel('画布')).toBeVisible()
    await panel('文字创作').click()
    await page.getByTestId('writing-documents').click()
    await page.getByRole('button', { name: '新建文档' }).click()
    const form = page.getByTestId('create-document-modal')
    await form.getByLabel('标题', { exact: true }).fill('灯塔来信')
    await form.getByLabel('文档类型').click()
    await page.getByRole('menuitem', { name: '文本', exact: true }).click()
    await form.getByLabel('初始正文').fill('天色将明，码头上的渔船陆续离港。')
    await form.getByRole('button', { name: '创建', exact: true }).click()
    await editDocument(page, { text: '远处的灯塔又闪了一下。', save: false })
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+s')
    await expect(page.getByTestId('document-save-status')).toHaveText('已保存')
    await captureThemes(page, 'writing')
    await panel('资产').click()
    const library = page.getByTestId('hua-library')
    const file = { name: '海港.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') }
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: '上传', exact: true }).click()
    await (await chooser).setFiles(file)
    await expect(library.getByRole('listitem')).toHaveCount(1)
    await library.evaluate((element, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '海港.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    }, MOCK_PNG_BASE64.shot1)
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await library.getByRole('button', { name: file.name, exact: true }).last().click()
    const details = page.getByRole('dialog')
    await expect(details.getByRole('button', { name: '另存为…' })).toHaveCount(0)
    const download = page.waitForEvent('download')
    await details.getByRole('button', { name: '下载', exact: true }).click()
    expect(await readFile(await (await download).path())).toEqual(file.buffer)
    await page.keyboard.press('Escape')
    await panel('画布').click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
    const pane = page.locator('.react-flow__pane')
    await page.getByRole('button', { name: '快捷键说明' }).click()
    const guide = page.getByRole('dialog', { name: '快捷键与画布操作' })
    const modifier = process.platform === 'darwin' ? '⌘' : 'Ctrl'
    await expect(guide.getByText('创建副本').locator('..').locator('kbd')).toHaveText([modifier, 'D'])
    await expect(guide.getByText('放大', { exact: true }).locator('..').locator('kbd')).toHaveText([modifier, '+'])
    await expect(guide.getByText('缩小', { exact: true }).locator('..').locator('kbd')).toHaveText([modifier, '−'])
    await captureThemes(page, 'shortcuts')
    await page.keyboard.press('Escape')
    await pane.click()
    const percent = page.getByRole('button', { name: '缩放百分比' })
    for (const prefix of ['ControlOrMeta+', '']) {
      await page.keyboard.press(prefix + '=')
      await expect(percent).toHaveText('120%')
      await page.keyboard.press(prefix + '-')
      await expect(percent).toHaveText('100%')
    }
    await pane.evaluate((element, bytes) => {
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '灯塔.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    }, MOCK_PNG_BASE64.character)
    const images = page.locator('.react-flow__node-local_upload')
    for (const shortcut of ['ControlOrMeta+d', 'Shift+d']) {
      await images.locator('footer').click()
      await page.keyboard.press(shortcut)
      await expect(images).toHaveCount(2)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(images).toHaveCount(1)
    }
    await page.keyboard.press('ControlOrMeta+z')
    await expect(images).toHaveCount(0)
    const node = await generateImage(page, '画一只猫')
    await expect(page.locator('[data-node-toolbar] a[download]')).toBeVisible()
    await expect.poll(() => node.getByRole('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(page.locator('[data-hua-tasks-toast][data-notice-status="succeeded"]')).toBeVisible()
    expect(requests).toHaveLength(1)
    await captureThemes(page, 'generation')
    await page.keyboard.press('Escape')
    await dropVideo(page, 1)
    await dropVideo(page, 2)
    await page.getByTestId('canvas-compose').click()
    const dialog = page.getByTestId('canvas-compose-dialog')
    const clips = dialog.getByRole('checkbox')
    await clips.first().check()
    await clips.last().check()
    await dialog.getByRole('button', { name: '添加片段 (2)' }).click()
    await dialog.getByRole('button', { name: '合成', exact: true }).click()
    const movie = dialog.getByRole('link', { name: '下载成片' })
    await expect(movie).toBeVisible({ timeout: 60_000 })
    const player = dialog.getByLabel('最近成片')
    await expect(player).toHaveJSProperty('videoWidth', 1920)
    await expect(movie).toHaveAttribute('href', await player.getAttribute('src') ?? '')
    await captureThemes(page, 'movie')
    const result = page.waitForEvent('download')
    await movie.click()
    const video = await result
    expect(video.suggestedFilename()).toBe('video.mp4')
    expect((await readFile(await video.path())).toString('ascii', 4, 8)).toBe('ftyp')
    expect(requests).toHaveLength(1)
  })
})

test('部署机说明、密码管理和升级提示只在浏览器版出现', async ({ page, request }) => {
  let checks = 0
  let offline = false
  const releases = createServer((_req, res) => {
    checks++
    if (offline) { res.writeHead(503).end(); return }
    res.end(JSON.stringify({ version: '1.10.0' }))
  })
  releases.listen(0, '127.0.0.1')
  try {
    await once(releases, 'listening')
    const address = releases.address()
    if (!address || typeof address === 'string') throw new Error('更新源未能启动')
    await withWeb(page, async () => {
      expect((await request.head(new URL('/auth', page.url()).href)).status()).toBe(401)
      expect(checks).toBe(0)
      await useChinese(page)
      await page.getByRole('button', { name: '设置', exact: true }).click()
      const settings = page.getByRole('dialog')
      await settings.getByRole('button', { name: '账号', exact: true }).click()
      await expect(settings.getByText('云端账号暂未开放，可使用自己的模型密钥')).toBeVisible()
      await expect(settings.getByRole('button', { name: '登录', exact: true })).toHaveCount(0)
      await expect(settings.getByRole('button', { name: '电脑操作' })).toHaveCount(0)
      await settings.getByRole('button', { name: '远程连接', exact: true }).click()
      await expect(settings.getByText(/作用于部署 hua 的电脑/)).toBeVisible()
      await expect(settings.getByText(/发现新版本 1.10.0/)).toBeVisible()
      await expect(settings.getByText('sh install-hua-web.sh')).toBeVisible()
      await captureThemes(page, 'web-settings')
      const devicePage = page.waitForEvent('popup')
      await settings.getByRole('link', { name: '管理密码与设备' }).click()
      const devices = await devicePage
      await expect(devices.getByRole('heading', { name: '密码与设备' })).toBeVisible()
      await expect(devices.getByText(/作用于部署 hua 的电脑/)).toBeVisible()
      await devices.getByRole('link', { name: '返回 hua', exact: true }).click()
      await expect(devices).toHaveURL(new URL('/', page.url()).href)
      await devices.close()
      await expect(settings).toBeVisible()
      offline = true
      await settings.getByRole('button', { name: '通用', exact: true }).click()
      await settings.getByRole('button', { name: '远程连接', exact: true }).click()
      await expect(settings.getByRole('alert')).toContainText('暂时无法检查更新')
      await expect(settings.getByText('sh install-hua-web.sh')).toHaveCount(0)
      await expect(settings.getByRole('link', { name: '管理密码与设备' })).toBeVisible()
    }, 'http://127.0.0.1:' + String(address.port))
  } finally { releases.close() }
})

test.describe('云端账号', () => {
  test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  test('浏览器通过云端短码确认，重启后恢复会员额度并可退出', async ({ page }) => {
    await verifyWebSignIn(page)
  })
})

async function captureAuthorization(page: Page, name: string) {
  await expect(page.locator('.brand')).toHaveText('hua')
  await expect(page.locator('.brand svg path')).toHaveCount(4)
  await captureThemes(page, name)
}

async function verifyWebSignIn(page: Page) {
  test.skip(process.env.HUA_WEB_CLOUD_E2E !== '1', '需要 Bun 和 cloud/api 依赖，使用隔离的本机认证服务')
  page.setDefaultTimeout(25_000)
  const commerce = await startAccountCloud({
    userId: '019b0000-0000-7000-8000-000000000001', accountId: '019b0000-0000-7000-8000-000000000002',
  })
  const server = spawn('bun', ['cloud/api/test/web-device-server.ts', commerce.origin], {
    cwd: resolve(import.meta.dirname, '../../..'), stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = new Promise<void>(resolve => server.once('close', () => resolve()))
  let startupFailure: Error | undefined
  server.on('error', error => { startupFailure = error })
  const startup = setTimeout(() => server.kill('SIGKILL'), 20_000)
  try {
    const output = createInterface({ input: server.stdout })
    const { value } = await output[Symbol.asyncIterator]().next()
    const endpoint = typeof value === 'string' && /^(http:\/\/127\.0\.0\.1:\d+) ([\w-]{43})$/u.exec(value)
    if (!endpoint) throw new Error('隔离云端未能启动', { cause: startupFailure })
    clearTimeout(startup)
    const cloud = { origin: endpoint[1]!, catalogKey: endpoint[2]!, publicKey: commerce.publicKey }
    let leaked = false
    const inspect = (frame: { payload: string | Buffer }) => {
      if (sensitiveField.test(frame.payload.toString())) leaked = true
    }
    page.on('websocket', connection => {
      connection.on('framereceived', inspect)
      connection.on('framesent', inspect)
    })
    await withWeb(page, async (_requests, restarted, home) => {
      const openSettings = page.getByRole('button', { name: /^(Settings|设置)$/u })
      const settings = page.getByRole('dialog')
      const openAccount = async () => {
        await expect(openSettings).toBeVisible()
        if (await page.getByRole('button', { name: 'Settings', exact: true }).count()) await useChinese(page)
        await openSettings.click()
        await settings.getByRole('button', { name: '账号', exact: true }).click()
        return settings.getByRole('region', { name: 'hua 账号' })
      }
      if (!restarted) {
        await page.goto(new URL('/auth', page.url()).href)
        const consent = page.getByRole('button', { name: '同意使用文件主密钥' })
        if (await consent.count()) {
          await page.getByRole('link', { name: '返回 hua' }).click()
          const unconfigured = await openAccount()
          await unconfigured.getByRole('button', { name: '登录', exact: true }).click()
          await expect(unconfigured.getByRole('alert')).toContainText('模型密钥的保存方式')
          await expect(unconfigured.getByRole('link', { name: '打开验证页面' })).toHaveCount(0)
          await captureThemes(page, 'credential-setup')
          await page.goto(new URL('/auth', page.url()).href)
          await consent.click()
          await expect(page.getByRole('alert')).toContainText('已启用文件主密钥')
        }
        await page.getByRole('link', { name: '返回 hua' }).click()
      }
      const account = await openAccount()
      if (!restarted) {
        await account.getByRole('button', { name: '登录', exact: true }).click()
        const code = await account.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/u).innerText()
        await expect(account.getByText('短码 10 分钟内有效')).toBeVisible()
        const open = account.getByRole('link', { name: '打开验证页面' })
        const cancel = account.getByRole('button', { name: '取消登录' })
        await expect(cancel).toBeEnabled()
        await expect(open).toHaveCSS('background-color', 'rgb(31, 30, 27)')
        await expect(cancel).toHaveCSS('background-color', 'rgb(250, 249, 246)')
        await expect(open).toHaveCSS('box-sizing', 'border-box')
        await captureThemes(page, 'device-login')
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
        await account.getByRole('button', { name: '复制', exact: true }).click()
        await expect(account.getByText('已复制', { exact: true })).toBeVisible()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)
        const opened = page.waitForEvent('popup')
        await open.click()
        const verify = await opened
        await expect(verify).toHaveURL(cloud.origin + '/auth/device')
        await captureAuthorization(verify, 'cloud-code')
        await verify.locator('[name=user_code]').fill(code)
        await verify.getByRole('button').click()
        await expect(verify.locator('[name=username]')).toBeVisible()
        await captureAuthorization(verify, 'cloud-login')
        await verify.locator('[name=username]').fill('test@example.com')
        await verify.locator('[name=password]').fill('correct-password')
        await verify.getByRole('button').click()
        await expect(verify.locator('dt')).toHaveText(['云端账号：', '设备：', '申请时间：'])
        await expect(verify.locator('dd')).toHaveText([
          '林青', /^hua 网页版 · (Linux|macOS|Windows) · [\da-f]{6}$/u, /GMT\+8 \d\d:\d\d:\d\d · (刚刚|\d+分钟前)/u,
        ])
        await expect(verify.locator('main')).toContainText(code)
        await expect(verify.locator('main')).toContainText('会员和额度')
        await captureAuthorization(verify, 'cloud-confirm')
        await verify.locator('button:not([formaction])').click()
        await expect(verify.locator('h1')).toHaveText('设备已授权')
        await captureAuthorization(verify, 'cloud-result')
        await verify.close()
      }
      await expect(account.getByText('林青', { exact: true })).toBeVisible()
      await expect(account.getByText('78,800')).toBeVisible()
      await expect(account.getByText('专业版', { exact: true })).toBeVisible()
      await expect(account.getByRole('alert')).toHaveCount(0)
      expect(await readFile(join(home, 'credentials.enc'), 'utf8')).not.toMatch(/refreshToken|access_token|林青/u)
      if (!restarted) {
        await captureThemes(page, 'cloud-account')
        await settings.getByRole('button', { name: '助手模型' }).click()
        const llm = settings.locator('[data-capability="llm"]').getByRole('button', { name: '云端 AI', exact: true })
        await expect(llm).toBeEnabled()
        await llm.click()
        await expect(llm).toHaveAttribute('aria-pressed', 'true')
        await expect(settings.getByText(/专业版 · 可用 78,800 额度/u)).toBeVisible()
      } else {
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
        const chat = page.locator('[data-phase="hero"]')
        await chat.getByRole('button', { name: /选择模型/u }).click()
        await page.getByRole('menuitemradio', { name: /Web test/u }).click()
        await chat.locator('[data-composer-input][contenteditable="true"]').fill('测试云端连接')
        await chat.getByRole('button', { name: '发送消息', exact: true }).click()
        await expect(page.locator('[data-conversation-content]').getByText('云端回放已收到消息')).toBeVisible()
        await openSettings.click()
        await settings.getByRole('button', { name: '账号', exact: true }).click()
        await account.getByRole('button', { name: '退出登录' }).click()
        await expect(account.getByText('登录后查看会员与额度')).toBeVisible()
        await expect(account.getByText('78,800')).toHaveCount(0)
      }
    }, '', cloud)
    expect(leaked).toBe(false)
  } finally {
    clearTimeout(startup)
    server.kill()
    const force = setTimeout(() => server.kill('SIGKILL'), 5000)
    try { await closed } finally {
      clearTimeout(force)
      await commerce.stop()
    }
  }
}
