import { expect, type Page } from 'playwright/test'

const ALLOW_ONCE_PATTERN = /^(Allow once|允许一次|本次同意)$/
const ALWAYS_ALLOW_PATTERN = /^(Always allow|始终允许|本会话内同意|本会话内不再问)$/
const REJECT_PATTERN = /^(Reject|拒绝)$/

/** Options for approving a pending spend or privileged tool call. */
export interface ApproveSpendOptions {
  readonly scope?: 'once' | 'always'
}

/**
 * Wait until a pending approval bar is visible on the page.
 * @param page - Active Electron renderer page.
 */
export async function waitForApprovalPrompt(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: ALLOW_ONCE_PATTERN }).first()).toBeVisible()
}

/**
 * Approve a pending spend/tool approval prompt (defaults to "Allow once").
 * @param page - Active Electron renderer page.
 * @param options - Choose `'once'` (default) or `'always'`.
 */
export async function approveSpend(page: Page, options: ApproveSpendOptions = {}): Promise<void> {
  const pattern = options.scope === 'always' ? ALWAYS_ALLOW_PATTERN : ALLOW_ONCE_PATTERN
  const button = page.getByRole('button', { name: pattern }).first()
  await expect(button).toBeVisible()
  await button.click()
}

/**
 * Reject a pending spend/tool approval prompt.
 * @param page - Active Electron renderer page.
 */
export async function rejectSpend(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: REJECT_PATTERN }).first()
  await expect(button).toBeVisible()
  await button.click()
}
