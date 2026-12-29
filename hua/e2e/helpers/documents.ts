import { expandSidebar } from './sidebar.ts'
import { expect, type Locator, type Page } from 'playwright/test'

const SAVE_BUTTON_PATTERN = /^(Save|保存)$/
const SAVED_STATUS_PATTERN = /^(Saved|已保存)$/

/** Options for editing a document in the Hua Documents workspace. */
export interface EditDocumentOptions {
  /** Optional document title to select from the list before editing. */
  readonly title?: string | RegExp
  /** Text to insert into the Plate editor. */
  readonly text: string
  /** Whether to append on a new line (`'append'`, default) or replace existing content (`'replace'`). */
  readonly mode?: 'append' | 'replace'
  /** Whether to click Save and wait for persisted state (default `true`). */
  readonly save?: boolean
}

/**
 * Open the Documents workspace from the Writing library and wait for the document list container.
 * @param page - Active Electron renderer page.
 * @returns Locator for the document list container.
 */
export async function openDocumentsPanel(page: Page): Promise<Locator> {
  await expandSidebar(page)
  await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Writing|文字创作)$/ }).click()
  const workspace = page.getByTestId('playbooks-workspace')
  await expect(workspace).toBeVisible()
  if (await workspace.getAttribute('data-view') === 'work') await page.getByTestId('script-detail-back').click()
  await page.getByTestId('writing-documents').click()
  const list = page.getByTestId('documents-list')
  await expect(list).toBeVisible()
  return list
}

/**
 * Select a document by title from the Documents sidebar list and wait for the editor to load.
 * @param page - Active Electron renderer page.
 * @param title - Document title or pattern.
 * @returns Locator for the Plate editor shell.
 */
export async function selectDocument(page: Page, title: string | RegExp): Promise<Locator> {
  const list = page.getByTestId('documents-list')
  await expect(list).toBeVisible()
  await list.getByRole('button', { name: title }).first().click()
  const editor = page.getByTestId('document-plate-editor')
  await expect(editor).toBeVisible()
  return editor
}

/**
 * Edit the currently open (or specified) document in the Plate editor and optionally save it.
 * @param page - Active Electron renderer page.
 * @param options - Target title, edit text, mode, and save behavior.
 */
export async function editDocument(page: Page, options: EditDocumentOptions): Promise<void> {
  if (options.title !== undefined) {
    await selectDocument(page, options.title)
  }
  const editorShell = page.getByTestId('document-plate-editor')
  await expect(editorShell).toBeVisible()
  const editable = editorShell.locator('[contenteditable="true"]').first()
  await expect(editable).toBeVisible()
  await editable.click()

  if (options.mode === 'replace') {
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.press('Backspace')
    await page.keyboard.type(options.text)
  } else {
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(options.text)
  }

  if (options.save !== false) {
    const saveButton = page.getByRole('button', { name: SAVE_BUTTON_PATTERN })
    await expect(saveButton).toBeEnabled()
    await saveButton.click()
    await expect(page.getByTestId('document-save-status')).toContainText(SAVED_STATUS_PATTERN)
  }
}
