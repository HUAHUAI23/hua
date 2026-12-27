import type { ElectronApplication, Page } from 'playwright/test'
import { stubSafeStorage } from './safe-storage.ts'

/** 打开中文界面的账号设置。 */
export async function openAccount(page: Page, app: ElectronApplication, resizeWindow: (width: number, height: number) => Promise<unknown>) {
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
