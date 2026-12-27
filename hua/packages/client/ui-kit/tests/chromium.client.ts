/** Browser specs use the same Playwright version as the CI installation command. */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

interface ChromiumLauncher<Browser> {
  executablePath(): string
  launch(options: { headless: true }): Promise<Browser>
}

/**
 * @returns The launcher or null for a local skip. CI requires the installed browser.
 */
export function loadChromium<Browser>(): ChromiumLauncher<Browser> | null {
  const require = createRequire(new URL('../../../../e2e/package.json', import.meta.url))
  const { chromium } = require('playwright') as { chromium: ChromiumLauncher<Browser> }
  const path = chromium.executablePath()
  if (existsSync(path)) return chromium

  const reason = `Chromium missing at ${path}. Run pnpm --filter @hua/e2e exec playwright install chromium`
  if (process.env.HUA_ROLE === 'CI') throw new Error(reason)
  process.stderr.write(`Skipping browser tests: ${reason}\n`)
  return null
}
