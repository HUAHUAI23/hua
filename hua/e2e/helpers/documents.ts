import { expect, type Page } from 'playwright/test'

const SAVE_BUTTON_PATTERN = /^(Save|保存)$/
const SAVED_STATUS_PATTERN = /^(Saved|已保存)$/

/** Options for editing a document in the active work or canvas. */
export interface EditDocumentOptions {
  /** Text to insert into the Plate editor. */
  readonly text: string
  /** Whether to append on a new line (`'append'`, default) or replace existing content (`'replace'`). */
  readonly mode?: 'append' | 'replace'
  /** Whether to click Save and wait for persisted state (default `true`). */
  readonly save?: boolean
}

/**
 * Edit the currently open document in the Plate editor and optionally save it.
 * @param page - Active Electron renderer page.
 * @param options - Edit text, mode, and save behavior.
 */
export async function editDocument(page: Page, options: EditDocumentOptions): Promise<void> {
  const dialog = page.getByTestId('document-editor-dialog')
  const editorShell = dialog.getByTestId('document-plate-editor')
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
    const saveButton = dialog.getByRole('button', { name: SAVE_BUTTON_PATTERN })
    await expect(saveButton).toBeEnabled()
    await saveButton.click()
    await expect(page.getByTestId('document-save-status')).toContainText(SAVED_STATUS_PATTERN)
  }
}
