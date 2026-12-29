/** 桌面端和浏览器版共用的侧栏操作。 */
import { expect, type Page } from 'playwright/test'

/**
 * 从收起状态打开导航。Windows 的展开按钮位于系统标题栏。
 * @param page - 应用主窗口。
 */
export async function expandSidebar(page: Page): Promise<void> {
  const collapsed = page.locator('[data-sidebar-collapsed]')
  if (!await collapsed.count()) return
  await page.locator('[data-sidebar-opener], html[data-windows-titlebar] [data-sidebar-toggle]').click()
  await expect(collapsed).toHaveCount(0)
}
