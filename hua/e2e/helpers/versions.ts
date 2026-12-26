import { expect, type Locator } from 'playwright/test'

/** Zero-based position in the visible strip or a stable task output key. */
export type NodeVersionTarget = number | { readonly versionKey: string }

/** Return the rendered thumbnails under one generation node. */
export function listNodeVersions(node: Locator): Locator {
  return node.getByTestId(/^version-select-/)
}

/** Switch outputs without clicking the video play button or opening the composer. */
export async function selectNodeVersion(node: Locator, target: NodeVersionTarget): Promise<Locator> {
  const item = typeof target === 'number'
    ? listNodeVersions(node).nth(target)
    : node.getByTestId(`version-select-${target.versionKey}`)
  await item.click()
  await expect(item).toHaveAttribute('aria-pressed', 'true')
  return item
}
