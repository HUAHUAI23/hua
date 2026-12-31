/**
 * Interface operations shared by the desktop end-to-end tests and the installed-package acceptance, so that a change
 * to these screens is made in one place. Every operation works in the English and the Chinese interface and uses only
 * locator actions, because the acceptance runs under tsx.
 */
import type { Locator, Page } from 'playwright/test'
import { expandSidebar } from './sidebar.ts'

/** Longer than a page's default: the first launch of an installed application is slow. */
const APPEAR_TIMEOUT_MS = 60_000

/**
 * Open Settings from the sidebar, including from a canvas with navigation collapsed.
 * @param page - Main workspace window.
 * @returns The settings dialog.
 */
export async function openSettings(page: Page): Promise<Locator> {
  await expandSidebar(page)
  await page.getByRole('button', { name: /^(Settings|设置)$/ }).first().click()
  return page.getByRole('dialog', { name: /^(Settings|设置)$/ })
}

/**
 * Open Settings > generation services.
 * @param page - Main workspace window.
 * @returns The settings dialog.
 */
export async function openModelsSettings(page: Page): Promise<Locator> {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: /^(Generation services|生成服务)$/ }).click()
  await settings.locator('#hua-settings-models-title').waitFor({ timeout: APPEAR_TIMEOUT_MS })
  return settings
}

/** Key source and optional service name. */
export interface NewImageConnection {
  readonly vendor: RegExp
  readonly apiKey: string
  /** Replaces the generated name. */
  readonly name?: string
  /** Address of a relay; without it the connection uses the official channel. */
  readonly relayUrl?: string
}

/**
 * Add a service with an official key or a relay address and key. The
 * connection is saved and tested when this returns, and the dialog still shows the result.
 * @param page - Main window showing generation services.
 * @param connection - Vendor, key and optional name.
 * @returns The dialog showing `connection-test-result`.
 */
export async function addImageConnection(page: Page, connection: NewImageConnection): Promise<Locator> {
  return addConnection(page, { ...connection, kind: 'image' })
}

type AssistantConnection =
  | { kind: 'compatible', baseUrl: string, model: string, apiKey: string, name: string }
  | { kind: 'gpt', relayUrl: string, apiKey: string, name?: string }

/**
 * Save an assistant connection with a custom model or the GPT relay's catalog.
 * @param page - Main window showing assistant models.
 * @param connection - Endpoint, credentials and model selection.
 * @returns The dialog showing the connection test result.
 */
export async function addAssistantConnection(page: Page, connection: AssistantConnection): Promise<Locator> {
  return addConnection(page, connection)
}

async function addConnection(page: Page, connection: AssistantConnection | (NewImageConnection & { kind: 'image' })) {
  const media = connection.kind === 'image'
  const add = media ? /^(Add service|添加服务)$/ : /^(Add connection|新增连接)$/
  await page.getByRole('button', { name: add }).first().click()
  const dialog = page.getByTestId('connection-dialog')
  const next = dialog.getByRole('button', { name: /^(Continue|继续)$/ })
  const vendor = media ? connection.relayUrl ? /^(Other relay|其他中转站)/ : connection.vendor
    : connection.kind === 'compatible' ? /^OpenAI compatible/ : /^OpenAI GPT/
  await dialog.getByRole('radio', { name: vendor }).click()
  await next.click()
  const address = dialog.getByLabel(/^(Address|地址)$/)
  if (connection.kind === 'compatible') {
    await address.fill(connection.baseUrl)
  } else if (connection.relayUrl !== undefined) {
    if (!media) await dialog.getByRole('radio', { name: /^(Relay|中转站)/ }).click()
    await address.fill(connection.relayUrl)
  }
  await dialog.getByLabel(/^(API key|API 密钥)$/).fill(connection.apiKey)
  if (connection.kind === 'compatible') {
    await dialog.getByRole('button', { name: /^(Add model|添加模型)$/ }).click()
    await dialog.getByLabel(/^(Model ID|模型名)$/).fill(connection.model)
    await dialog.getByRole('button', { name: /^(Confirm addition|确认添加)$/ }).click()
    await dialog.getByRole('checkbox', { name: connection.model, exact: true, checked: true }).waitFor()
  }
  const relay = media && connection.relayUrl !== undefined
  if (relay) await dialog.getByText(/Free check|免费检查/).waitFor()
  if (connection.name !== undefined) {
    await dialog.getByRole('button', { name: /^(Advanced settings|高级设置)/ }).click()
    await dialog.getByLabel(/^(Name|连接名称)$/).fill(connection.name)
  }
  await dialog.getByRole('button', { name: relay ? /^(Add|添加)$/ : /^(Save connection|保存连接)$/ }).click()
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
 * @param dialog - Connection wizard showing its test result.
 */
export async function closeConnectionResult(dialog: Locator): Promise<void> {
  // A failed test offers "return and edit" next to a plain close; a success offers only Done.
  await dialog.getByRole('button', { name: /^(Done|完成|Close|先关闭)$/ }).last().click()
  await dialog.waitFor({ state: 'detached' })
}

/**
 * The card of one saved connection in generation services.
 * @param page - Main window showing generation services.
 * @param name - Exact connection name, or a pattern for a generated one.
 * @returns The list item.
 */
export function connectionCard(page: Page, name: string | RegExp): Locator {
  const exact = typeof name === 'string'
  return page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact }) })
}

/**
 * Match a generation card by its own name, even when another shot mentions it in a continuation label.
 * @param page - Main window showing the canvas editor.
 * @param title - Exact node title or a pattern for a localized default title.
 * @returns Matching canvas nodes, including duplicates after repeated generation.
 */
export function generationNode(page: Page, title: string | RegExp): Locator {
  return page.locator('.react-flow__node').filter({
    has: page.getByRole('article', { name: title, exact: typeof title === 'string' }),
  })
}

/**
 * Create an image generation node from the canvas menu.
 * @param page - Main window showing the canvas editor.
 */
export async function addImageNode(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^(New node|新建节点)$/ }).click()
  await page.getByRole('menuitem', { name: /^(Generate image|生成图片)/ }).click()
}

/**
 * Create an image node, select it, enter a prompt in the generation panel and send it.
 * @param page - Main window showing the editor of a canvas without image nodes.
 * @param prompt - Text to generate from.
 * @param modelKey - Model to pick before sending; required when the node starts without a model. If the editor still
 *   reports no connection for it, the model's connection is rechecked first.
 * @returns The new node, which shows the image once the task finishes.
 */
export async function generateImage(page: Page, prompt: string, modelKey?: string): Promise<Locator> {
  await addImageNode(page)
  const node = page.locator('.react-flow__node-image_generation')
  await node.click()
  const composer = page.getByTestId('generation-composer')
  if (modelKey !== undefined) {
    await composer.getByRole('button', { name: /^(Model|模型)$/ }).click()
    await composer.locator(`[data-model-key="${modelKey}"]`).click()
  }
  await composer.getByRole('textbox', { name: /^(Prompt|提示词)$/ }).fill(prompt)
  if (modelKey !== undefined) {
    // The editor read model availability when it opened, which may be before the connection was saved.
    const recheck = composer.getByTestId('inspector-recheck-connection')
    await recheck.or(composer.locator('[data-testid="node-run-button"]:enabled')).first().waitFor()
    if (await recheck.isVisible()) await recheck.click()
  }
  await composer.getByTestId('node-run-button').click()
  return node
}
