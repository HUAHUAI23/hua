/**
 * Interface operations shared by the desktop end-to-end tests and the installed-package acceptance, so that a change
 * to these screens is made in one place. Every operation works in the English and the Chinese interface and uses only
 * locator actions, because the acceptance runs under tsx.
 */
import type { Locator, Page } from 'playwright/test'

/** Longer than a page's default: the first launch of an installed application is slow. */
const APPEAR_TIMEOUT_MS = 60_000

/**
 * Open Settings > Models & connections, as a user does from the sidebar.
 * @param page - Main window with the Settings button visible.
 * @returns The settings dialog.
 */
export async function openModelsSettings(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: /^(Settings|设置)$/ }).first().click()
  const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
  await settings.getByRole('button', { name: /^(Models & connections|模型与连接)$/ }).click()
  await settings.locator('#hua-settings-models-title').waitFor({ timeout: APPEAR_TIMEOUT_MS })
  return settings
}

/** What to enter in the three steps of the connection wizard. */
export interface NewImageConnection {
  readonly vendor: RegExp
  readonly apiKey: string
  /** Replaces the generated name. */
  readonly name?: string
}

/**
 * Add an image connection through the official channel: use, vendor, then the API key. The connection is saved and
 * tested when this returns, and the dialog still shows the result.
 * @param page - Main window showing Models & connections.
 * @param connection - Vendor, key and optional name.
 * @returns The dialog showing `connection-test-result`.
 */
export async function addImageConnection(page: Page, connection: NewImageConnection): Promise<Locator> {
  await page.getByRole('button', { name: /^(Add connection|新增连接)$/ }).first().click()
  const dialog = page.getByRole('dialog', { name: /^(Add connection|新增连接)$/ })
  const next = dialog.getByRole('button', { name: /^(Continue|继续)$/ })
  await dialog.getByRole('radio', { name: /^(Images|图片)/ }).click()
  await next.click()
  await dialog.getByRole('radio', { name: connection.vendor }).click()
  await next.click()
  await dialog.getByLabel(/^(API key|API 密钥)$/).fill(connection.apiKey)
  if (connection.name !== undefined) await dialog.getByLabel(/^(Name|连接名称)$/).fill(connection.name)
  await dialog.getByRole('button', { name: /^(Save connection|保存连接)$/ }).click()
  const result = dialog.getByTestId('connection-test-result')
  const failed = dialog.getByRole('alert')
  await result.or(failed).first().waitFor({ timeout: APPEAR_TIMEOUT_MS })
  if (!await result.isVisible()) {
    throw new Error(`Models settings could not save the connection: ${await failed.first().innerText()}`)
  }
  return dialog
}

/**
 * Close the wizard from its result step, whether or not the test of the saved connection succeeded.
 * @param dialog - Dialog returned by {@link addImageConnection}.
 */
export async function closeConnectionResult(dialog: Locator): Promise<void> {
  // A failed test offers "return and edit" next to a plain close; a success offers only Done.
  await dialog.getByRole('button', { name: /^(Done|完成|Close|先关闭)$/ }).last().click()
  await dialog.waitFor({ state: 'detached' })
}

/**
 * The card of one saved connection in Models & connections.
 * @param page - Main window showing Models & connections.
 * @param name - Exact connection name, or a pattern for a generated one.
 * @returns The list item.
 */
export function connectionCard(page: Page, name: string | RegExp): Locator {
  const exact = typeof name === 'string'
  return page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact }) })
}

/**
 * Create an image generation node from the canvas menu.
 * @param page - Main window showing the canvas editor.
 */
export async function addImageNode(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^(New node|新建节点)$/ }).click()
  await page.getByRole('menuitem', { name: /^(Generate image|生成图片)$/ }).click()
}

/**
 * Create an image node, select it, enter a prompt in the generation panel and send it.
 * @param page - Main window showing the editor of a canvas without image nodes.
 * @param prompt - Text to generate from.
 * @returns The new node, which shows the image once the task finishes.
 */
export async function generateImage(page: Page, prompt: string): Promise<Locator> {
  await addImageNode(page)
  const node = page.locator('.react-flow__node-image_generation')
  await node.click()
  const composer = page.getByTestId('generation-composer')
  await composer.getByRole('textbox', { name: /^(Prompt|提示词)$/ }).fill(prompt)
  // The node shows the prompt once the canvas accepted the edit, so sending uses it.
  await node.filter({ hasText: prompt }).waitFor()
  await composer.getByTestId('node-run-button').click()
  return node
}
