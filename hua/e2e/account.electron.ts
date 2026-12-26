/** 账号设置在产品 profile 中的验收：公开价格、登录后的会员与额度、购买与账单、离线与重连。 */
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from 'playwright/test'
import { ACCESS_TOKEN_SECONDS, startAccountCloud, type AccountCloud } from './fixtures/account-cloud.ts'
import { withApp } from './fixtures.ts'
import { stubSafeStorage } from './helpers/safe-storage.ts'

/** 浅色与深色各截一张，文件名带主题。 */
async function screenshots(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark')
    await page.screenshot({ path: test.info().outputPath(`account-${name}-${colorScheme}.png`), animations: 'disabled' })
  }
}

/** 打开中文界面的账号设置。 */
async function openAccount(page: Page, app: ElectronApplication, resizeWindow: (width: number, height: number) => Promise<unknown>) {
  // 无桌面钥匙串的开发机：只替换系统安全存储与打开浏览器，账号、权益与界面都走产品实现。
  await stubSafeStorage(app)
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => { Reflect.set(globalThis, 'huaOpenedUrl', url) }
  })
  await resizeWindow(1440, 900)
  await page.getByRole('button', { name: /^(Settings|设置)$/ }).click()
  const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
  // 截图使用中文界面。
  await settings.getByRole('button', { name: /^(General|通用)$/ }).click()
  await settings.getByRole('button', { name: /^English$/ }).click()
  await page.getByRole('menuitem', { name: '中文' }).click()
  await settings.getByRole('button', { name: /^(Account|账号)$/ }).click()
  return settings.getByRole('region', { name: /^(Hua account|Hua 账号)$/ })
}

/** 从账号页发起登录，并模拟浏览器授权后的回调。 */
async function signIn(account: Locator, app: ElectronApplication) {
  await account.getByRole('button', { name: /^(Sign in|登录)$/ }).click()
  await expect.poll(() => app.evaluate(() => Reflect.get(globalThis, 'huaOpenedUrl') as string | undefined))
    .toContain('user_code=ABCD-EFGH')
  // Wait for the renderer to apply the startSignIn response before simulating browser approval.
  await expect(account.getByRole('button', { name: /^(Cancel sign-in|取消登录)$/ })).toBeEnabled()
  await app.evaluate(({ app: main }) => {
    main.emit('open-url', { preventDefault() {} }, `hua://auth/callback?code=${'c'.repeat(43)}`)
  })
}

function cloudPatch(cloud: AccountCloud): string {
  return `
- id: hua-account
  config:
    apiBaseUrl: ${JSON.stringify(cloud.origin)}
- id: hua-entitlement
  config:
    publicKeys: ${JSON.stringify({ [cloud.origin]: [cloud.publicKey] })}
`
}

test('模型设置显式切换来源，对话和画布显示云端额度与报价', async () => {
  test.setTimeout(150_000)
  const cloud = await startAccountCloud()
  try {
    await withApp(async ({ page, electron, resizeWindow, openCanvas, chat: sendFirst }) => {
      const account = await openAccount(page, electron(), resizeWindow)
      await signIn(account, electron())
      await expect(account.getByText('78,800')).toBeVisible()
      const settings = page.getByRole('dialog', { name: '设置' })
      await settings.getByRole('button', { name: 'AI 服务' }).click()
      const source = (kind: string, name: string) =>
        settings.locator(`[data-capability="${kind}"]`).getByRole('button', { name, exact: true })
      await expect(settings.getByText(/专业版 · 可用 78,800 额度/u)).toBeVisible()
      await expect(source('audio', '云端 AI')).toBeDisabled()
      await expect(source('image', '我的连接')).toHaveAttribute('aria-pressed', 'true')
      await source('image', '云端 AI').click()
      await expect(source('image', '云端 AI')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
      await openCanvas()
      const chat = page.getByRole('complementary', { name: '对话' })
      await expect(chat.getByText('我的连接')).toBeVisible()
      await sendFirst('在画布上添加文本节点：清晨的湖泊')
      await expect(chat.getByText(/已在画布上添加文本节点/u)).toBeVisible()
      const selector = chat.getByRole('button', { name: /选择模型/u })
      await expect(selector).toBeEnabled()
      await selector.click()
      await page.getByRole('menuitem', { name: /切换来源.*我的连接/u }).click()
      await source('llm', '云端 AI').click()
      await expect(source('llm', '云端 AI')).toHaveAttribute('aria-pressed', 'true')
      await settings.getByText(/专业版 · 可用 78,800 额度/u).scrollIntoViewIfNeeded()
      await screenshots(page, 'model-sources')
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
      await expect(chat.getByText(/按实际 token 用量计费/u)).toBeVisible()
      await page.getByRole('button', { name: '新建节点' }).click()
      await page.getByRole('menuitem', { name: '生成图片' }).click()
      await page.locator('.react-flow__node-image_generation').click()
      const composer = page.getByTestId('generation-composer')
      await composer.locator('textarea').fill('清晨，薄雾下的山间湖泊，湖边停着一艘木船')
      await expect(composer.getByText('预计 24 额度')).toBeVisible()
      await expect(composer.getByTestId('node-run-button')).toBeEnabled()
      await expect(composer.getByText(/专业版 · 可用 78,800 额度/u)).toBeVisible()
      await screenshots(page, 'cloud-estimate')
      await selector.click()
      await expect(page.getByRole('menuitem', { name: /切换来源.*78,800/u })).toBeVisible()
      await screenshots(page, 'chat-source')
      await page.keyboard.press('Escape')
      await expect(selector).toHaveAttribute('aria-expanded', 'false')
      await resizeWindow(1100, 760)
      await expect(composer.getByTestId('node-run-button')).toBeInViewport()
      await expect(composer.getByText('预计 24 额度')).toBeInViewport()
      await resizeWindow(1440, 900)
      const images = page.locator('.react-flow__node-image_generation')
      await images.click({ position: { x: 18, y: 18 } })
      await page.keyboard.press('ControlOrMeta+d')
      await expect(images).toHaveCount(2)
      const original = page.locator('.react-flow__node-image_generation:not(.selected)')
      await original.click({ position: { x: 18, y: 18 }, modifiers: ['Shift'] })
      const runSelected = page.getByRole('button', { name: '运行选中节点' })
      await expect(page.getByText('预计 48 额度')).toBeInViewport()
      await expect(runSelected).toBeEnabled()
      await screenshots(page, 'cloud-selection')
      await resizeWindow(1100, 760)
      await expect(runSelected).toBeInViewport()
      await expect(page.getByText('预计 48 额度')).toBeInViewport()
      await resizeWindow(1440, 900)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(images).toHaveCount(1)
      await expect(runSelected).toHaveCount(0)
      await images.click({ position: { x: 18, y: 18 } })
      await composer.getByRole('button', { name: '切换来源' }).click()
      await source('image', '我的连接').click()
      await expect(source('image', '我的连接')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await expect(composer.getByText('我的连接')).toBeVisible()
      await expect(composer.getByText('预计 24 额度')).toHaveCount(0)
      await expect(composer.getByTestId('node-run-button')).toBeEnabled()
      await page.getByRole('button', { name: '你的画布', exact: true }).click()
      await page.getByRole('button', { name: '新建画布' }).click()
      const draft = chat.getByPlaceholder('描述你想创作的内容')
      await expect(draft).toBeVisible()
      await expect(chat.getByText(/按实际 token 用量计费/u)).toBeVisible()
      await draft.fill('保留这份草稿')
      await expect(chat.getByRole('button', { name: '发送', exact: true })).toBeEnabled()
      await chat.getByRole('button', { name: '切换来源' }).click()
      await settings.getByRole('button', { name: '账号设置' }).click()
      await account.getByRole('button', { name: '退出登录' }).click()
      await expect(account.getByText('登录后查看会员与额度')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(chat.getByText(/登录后查看会员与额度/u)).toBeVisible()
      await expect(chat.getByText(/78,800/u)).toHaveCount(0)
      await expect(draft).toHaveValue('保留这份草稿')
      await expect(chat.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
    }, { patch: cloudPatch(cloud) + `
- insert:
    - id: hua-model-pricing-replay
      name: ${JSON.stringify(join(import.meta.dirname, 'fixtures/model-pricing.mjs'))}
` })
  } finally {
    await cloud.stop()
  }
})

test('账号设置展示公开价格、会员额度和离线状态，并能重连与退出', async () => {
  test.setTimeout(150_000)
  const cloud = await startAccountCloud()
  try {
    await withApp(async ({ page, electron, resizeWindow }) => {
      const account = await openAccount(page, electron(), resizeWindow)

      // 未登录即可查看价格。
      await expect(account.getByText(/Sign in to see your membership|登录后查看会员与额度/)).toBeVisible()
      await account.getByRole('button', { name: /^(View plans and prices|查看会员与价格)$/ }).click()
      await expect(account.getByText(/¥39\.00/)).toBeVisible()
      await expect(account.getByText(/¥999\.00/)).toBeVisible()
      await screenshots(page, 'signed-out-prices')
      await account.getByRole('button', { name: /^(Hide plans and prices|收起会员与价格)$/ }).click()

      await signIn(account, electron())

      await expect(account.getByText('林青')).toBeVisible()
      await expect(account.getByText('78,800')).toBeVisible()
      await expect(account.getByText('300 GB')).toBeVisible()
      await expect(account.getByText(/^(Ends|到期) /)).toBeVisible()
      await expect(account.getByText(/^\+200 GB，至 /)).toBeVisible()
      await expect(account.getByText(/^(Updated|更新于) /)).toBeVisible()
      await screenshots(page, 'member')

      await account.getByRole('button', { name: /^(Refresh|刷新)$/ }).click()
      await expect(account.getByRole('button', { name: /^(Refresh|刷新)$/ })).toBeEnabled()

      // 访问令牌过期后断网，下一次刷新使账号进入离线状态，缓存仍然可见。
      await cloud.stop()
      await page.waitForTimeout((ACCESS_TOKEN_SECONDS + 1) * 1000)
      await account.getByRole('button', { name: /^(Refresh|刷新)$/ }).click()
      await expect(account.getByText(/Offline\. Showing the data|当前离线/)).toBeVisible()
      await expect(account.getByText('78,800')).toBeVisible()
      await expect(account.getByText(/^(Last synced|上次同步) /)).toBeVisible()
      await expect(account.getByText(/stay available until|本机订阅功能可继续使用至/)).toBeVisible()
      await screenshots(page, 'offline')

      await cloud.start()
      await account.getByRole('button', { name: /^(Retry|重试)$/ }).click()
      await expect(account.getByText(/^(Updated|更新于) /)).toBeVisible()
      await expect(account.getByText(/Offline\. Showing the data|当前离线/)).toHaveCount(0)

      await account.getByRole('button', { name: /^(Sign out|退出登录)$/ }).click()
      await expect(account.getByText(/Sign in to see your membership|登录后查看会员与额度/)).toBeVisible()
      await expect(account.getByText('78,800')).toHaveCount(0)
    }, { patch: cloudPatch(cloud) })
  } finally {
    await cloud.stop()
  }
})

test('用支付宝和微信支付扫码购买，取消后等待确认，并核对订单与流水', async () => {
  test.setTimeout(150_000)
  const cloud = await startAccountCloud()
  try {
    await withApp(async ({ page, electron, resizeWindow }) => {
      const account = await openAccount(page, electron(), resizeWindow)
      await signIn(account, electron())
      await expect(account.getByText('78,800')).toBeVisible()
      const button = (name: string) => account.getByRole('button', { name, exact: true })

      // 微信支付：连续点击只产生一单，付款后自动显示发放结果并刷新额度。
      await button('查看会员与价格').click()
      await button('购买 50,000 额度').click()
      await expect(account.getByRole('radio', { name: '微信支付' })).toBeChecked({ checked: false })
      await account.getByRole('radio', { name: '微信支付' }).check()
      await screenshots(page, 'purchase')
      await button('下单并扫码支付').dblclick()
      await expect(account.getByRole('img', { name: '微信支付付款码' })).toBeInViewport({ ratio: 1 })
      expect(cloud.createdOrders()).toBe(1)
      await screenshots(page, 'payment')
      cloud.payLatest()
      await expect(account.getByText('已发放', { exact: true })).toBeVisible()
      await expect(account.getByText('128,800')).toBeVisible()
      await button('完成').click()

      // 支付宝：取消后显示确认中，直到渠道确认。
      await button('续费 专业版 · 按月').click()
      await account.getByRole('radio', { name: '支付宝' }).check()
      await button('下单并扫码支付').click()
      await expect(account.getByRole('img', { name: '支付宝付款码' })).toBeVisible()
      await button('取消订单').click()
      await expect(account.getByText('确认中', { exact: true })).toBeVisible()
      await expect(account.getByRole('img', { name: '支付宝付款码' })).toHaveCount(0)
      await screenshots(page, 'cancelling')

      // 离开后从订单列表继续看到同一状态，确认后自动更新。不认识的商品类型、支付方式和状态只影响该条。
      await button('订单').click()
      const orders = account.getByRole('list', { name: '订单' }).getByRole('listitem')
      await expect(orders).toHaveCount(7)
      await expect(orders.nth(0)).toContainText('确认中')
      await expect(orders.nth(1)).toContainText('50,000 额度')
      await expect(orders.nth(2)).toContainText('30,000 额度')
      await expect(orders.nth(2)).not.toContainText('credits · 版本 1')
      await expect(orders.nth(3)).toContainText('其他支付方式')
      await expect(orders.nth(4)).toContainText('未知状态')
      await expect(orders.nth(5)).toContainText('订单商品')
      await expect(orders.nth(5)).not.toContainText('gift-v2')
      cloud.confirmCancellations()
      await expect(orders.nth(0)).toContainText('已取消')
      await orders.nth(2).scrollIntoViewIfNeeded()
      await screenshots(page, 'orders')
      await button('继续支付 30,000 额度').click()
      await expect(account.getByRole('img', { name: '支付宝付款码' })).toBeVisible()
      await expect(account.getByText('30,000 额度', { exact: true })).toBeVisible()
      await expect(account.getByText('50,000 额度', { exact: true })).toHaveCount(0)
      await screenshots(page, 'legacy-payment')

      await button('额度流水').click()
      const transactions = account.getByRole('list', { name: '额度流水' }).getByRole('listitem')
      await expect(transactions).toHaveCount(3)
      await expect(transactions.nth(0)).toContainText('+50,000')
      await transactions.nth(2).scrollIntoViewIfNeeded()
      await screenshots(page, 'transactions')
      await account.getByRole('combobox', { name: '类型' }).selectOption('settle')
      await expect(transactions).toHaveCount(1)

      // 到达发放时刻后，不需要操作就看到新额度。
      cloud.grantAfter(4_000)
      await button('刷新').click()
      await expect(account.getByText(/^下次发放 /)).toBeVisible()
      await expect(account.getByText('228,800')).toBeVisible()
    }, { patch: cloudPatch(cloud) })
  } finally {
    await cloud.stop()
  }
})

test('未接入云端的版本在账号页说明状态，不提供登录与价格', async () => {
  test.setTimeout(120_000)
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await page.getByRole('button', { name: /^(Settings|设置)$/ }).click()
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    await settings.getByRole('button', { name: /^(Account|账号)$/ }).click()
    const account = settings.getByRole('region', { name: /^(Hua account|Hua 账号)$/ })
    await expect(account.getByText(/This version is not connected to the cloud|当前版本未接入云端/)).toBeVisible()
    await expect(account.getByRole('button')).toHaveCount(0)
    await screenshots(page, 'not-connected')
  }, {
    patch: `
- id: hua-account
  config:
    cloudEnvironment: none
    apiBaseUrl: ''
    gatewayBaseUrl: ''
`,
  })
})
