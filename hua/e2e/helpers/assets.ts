import { expect, type Locator, type Page } from 'playwright/test'

const ASSETS_SIDEBAR_PATTERN = /^(Assets|资产)$/
const MORE_SIDEBAR_PATTERN = /^(More|更多)$/

/**
 * Open the Story Assets board from the left sidebar (expanding the "More" menu when collapsed)
 * and wait for it to render.
 * @param page - Active Electron renderer page.
 * @returns Locator for the visible Story Assets board.
 */
export async function openAssetsBoard(page: Page): Promise<Locator> {
  const entry = page.getByText(ASSETS_SIDEBAR_PATTERN).first()
  if (!(await entry.isVisible().catch(() => false))) {
    const more = page.getByText(MORE_SIDEBAR_PATTERN).first()
    if (await more.isVisible().catch(() => false)) {
      await more.click()
    }
  }
  await entry.click()
  const board = page.getByTestId('hua-assets-board')
  await expect(board).toBeVisible()
  return board
}

/**
 * Assert that a story asset matching `nameOrRef` is visible in the Story Assets board.
 * @param page - Active Electron renderer page.
 * @param nameOrRef - Asset display name or `@ref` key.
 * @returns Locator for the matching element inside the board.
 */
export async function expectAssetVisible(page: Page, nameOrRef: string | RegExp): Promise<Locator> {
  const board = page.getByTestId('hua-assets-board')
  await expect(board).toBeVisible()
  const item = board.getByText(nameOrRef).first()
  await expect(item).toBeVisible()
  return item
}
