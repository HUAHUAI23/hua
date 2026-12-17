import { expect, type Locator, type Page } from 'playwright/test'

/** Selector for choosing a specific version item inside `VersionGallery`. */
export type NodeVersionTarget = number | { readonly versionKey: string }

/**
 * Click a generation node to open its inspector and return the locator for all rendered version items.
 * @param page - Active Electron renderer page.
 * @param node - Target generation node locator on the canvas.
 * @returns Locator matching all `version-item-*` cards in the node inspector.
 */
export async function listNodeVersions(page: Page, node: Locator): Promise<Locator> {
  await expect(node).toBeVisible()
  await node.click()
  const inspector = page.getByTestId('generation-node-inspector')
  await expect(inspector).toBeVisible()
  return inspector.getByTestId(/^version-item-/)
}

/**
 * Switch the active output version of a generation node via its inspector VersionGallery.
 * @param page - Active Electron renderer page.
 * @param node - Target generation node locator on the canvas.
 * @param target - 0-based index in the version list or an explicit `versionKey`.
 * @returns Locator for the newly selected version card.
 */
export async function selectNodeVersion(
  page: Page,
  node: Locator,
  target: NodeVersionTarget,
): Promise<Locator> {
  const items = await listNodeVersions(page, node)
  const inspector = page.getByTestId('generation-node-inspector')
  const item = typeof target === 'number'
    ? items.nth(target)
    : inspector.getByTestId(`version-item-${target.versionKey}`)

  await expect(item).toBeVisible()
  const selectButton = item.getByTestId(/^version-select-/)
  await expect(selectButton).toBeVisible()
  if (await selectButton.isEnabled()) {
    await selectButton.click()
  }

  await expect(item).toHaveAttribute('data-effective', 'true')
  await expect(item).toHaveAttribute('data-selection-mode', 'manual')
  return item
}
