import { expect, type Locator, type Page } from 'playwright/test'

const ASSETS_SIDEBAR_PATTERN = /^(Assets|资产)$/

/**
 * Fill the open canvas asset dialog and select the scene category.
 * @param page - Active Electron renderer page.
 * @param name - Name for the new scene.
 * @returns The dialog ready for submission.
 */
export async function fillSceneAssetDialog(page: Page, name: string): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: /Save to story assets|保存到故事资产/ })
  await dialog.getByRole('textbox', { name: /^(Name|名称)$/ }).fill(name)
  const category = dialog.getByRole('button', { name: /^(Category|类别)/ })
  await category.click()
  await page.getByRole('menuitem', { name: /^(Scene|场景)$/ }).click()
  await expect(category).toHaveText(/^(Scene|场景)$/)
  return dialog
}

/**
 * Open the Story Assets board from the left sidebar and wait for it to render.
 * @param page - Active Electron renderer page.
 * @returns Locator for the visible Story Assets board.
 */
export async function openAssetsBoard(page: Page): Promise<Locator> {
  await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: ASSETS_SIDEBAR_PATTERN }).click()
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
  // The reference badge now contains the name too. Only the exact title opens the asset.
  const item = board.getByTestId(/^hua-asset-card-/).getByText(nameOrRef, { exact: true })
  await expect(item).toBeVisible()
  return item
}
