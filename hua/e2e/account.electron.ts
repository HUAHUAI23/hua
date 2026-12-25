/** 账号设置在产品 profile 中的验收：公开价格、登录后的会员与额度、离线与重连。 */
import { expect, test, type Page } from 'playwright/test'
import { ACCESS_TOKEN_SECONDS, startAccountCloud } from './fixtures/account-cloud.ts'
import { withApp } from './fixtures.ts'

/** 浅色与深色各截一张，文件名带主题。 */
async function screenshots(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark')
    await page.screenshot({ path: test.info().outputPath(`account-${name}-${colorScheme}.png`), animations: 'disabled' })
  }
}

test('账号设置展示公开价格、会员额度和离线状态，并能重连与退出', async () => {
  test.setTimeout(150_000)
  const cloud = await startAccountCloud()
  try {
    await withApp(async ({ page, electron, resizeWindow }) => {
      // 无桌面钥匙串的开发机：只替换系统安全存储与打开浏览器，账号、权益与界面都走产品实现。
      await electron().evaluate(({ safeStorage, shell }) => {
        const scramble = (value: Buffer): Buffer => Buffer.from(value.map(byte => byte ^ 0x5a))
        safeStorage.isEncryptionAvailable = () => true
        safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
        safeStorage.encryptString = value => scramble(Buffer.from(value))
        safeStorage.decryptString = value => scramble(value).toString()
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
      const account = settings.getByRole('region', { name: /^(Hua account|Hua 账号)$/ })

      // 未登录即可查看价格。
      await expect(account.getByText(/Sign in to see your membership|登录后查看会员与额度/)).toBeVisible()
      await account.getByRole('button', { name: /^(View plans and prices|查看会员与价格)$/ }).click()
      await expect(account.getByText(/¥39\.00/)).toBeVisible()
      await expect(account.getByText(/¥999\.00/)).toBeVisible()
      await screenshots(page, 'signed-out-prices')
      await account.getByRole('button', { name: /^(Hide plans and prices|收起会员与价格)$/ }).click()

      await account.getByRole('button', { name: /^(Sign in|登录)$/ }).click()
      await expect.poll(() => electron().evaluate(() => Reflect.get(globalThis, 'huaOpenedUrl') as string | undefined))
        .toContain('user_code=ABCD-EFGH')
      await electron().evaluate(({ app }) => {
        app.emit('open-url', { preventDefault() {} }, `hua://auth/callback?code=${'c'.repeat(43)}`)
      })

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
    }, {
      patch: `
- id: hua-account
  config:
    apiBaseUrl: ${JSON.stringify(cloud.origin)}
- id: hua-entitlement
  config:
    publicKeys: ${JSON.stringify({ [cloud.origin]: [cloud.publicKey] })}
`,
    })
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
