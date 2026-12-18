/** Check client activation in the assembled Electron application. */
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

// Use the same Playwright installation as the Hua desktop fixtures.
const { _electron } = createRequire(new URL('../../../hua/e2e/package.json', import.meta.url))('playwright')

/**
 * @param {string} executablePath Installed Electron executable.
 * @param {{ home?: string, screenshotPath?: string, hideHuaBundlePreload?: string }} [options] Isolated application data, screenshot destination, and optional missing-bundle fault injection.
 * @returns {Promise<void>} Resolves after the canvas home is visible; rejects if startup failure replaces it.
 */
export async function smokeRenderer(executablePath, options = {}) {
  const ownedHome = options.home === undefined
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'desktop-renderer-smoke-'))
  try {
    const env = scrubWindowsSigningEnvironment(process.env)
    delete env.ELECTRON_RUN_AS_NODE
    delete env.HUA_MODEL_MODE
    const userData = join(home, 'electron')
    const app = await _electron.launch({
      executablePath,
      args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData],
      env: {
        ...env, NODE_OPTIONS: options.hideHuaBundlePreload === undefined
          ? '' : `--require="${options.hideHuaBundlePreload.replaceAll('\\', '/').replaceAll('"', '\\"')}"`,
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        HUA_HOME: home, DSH_HOME: join(home, 'dsh'), NARB_NATIVE_CACHE_DIR: join(home, 'native'),
        DSH_DESKTOP_USER_DATA_DIR: userData, DSH_DESKTOP_OPEN_DEVTOOLS: '0',
        // Keep real credentials out of the smoke process.
        DEEPSEEK_API_KEY: 'renderer-smoke-no-call',
      },
    })
    try {
      const page = await app.firstWindow({ timeout: 60_000 })
      const failure = Promise.withResolvers()
      const inspect = message => {
        const text = message.text()
        if (/\bentr(?:y|ies) did not activate\b/u.test(text)) failure.reject(new Error(text))
      }
      const inspectHistory = async () => {
        for (const message of await page.consoleMessages({ filter: 'all' })) inspect(message)
      }
      page.on('console', inspect)
      try {
        await Promise.race([
          failure.promise,
          (async () => {
            await inspectHistory()
            const failurePage = page.locator('[data-hua-startup-failure]')
            const outcome = await Promise.race([
              (async () => {
                await page.waitForURL('dsh-app://app/**', { timeout: 60_000 })
                await page.locator('#root > :not([data-dsh-boot]):not([data-hua-startup-failure])').first()
                  .waitFor({ state: 'attached', timeout: 60_000 })
                return 'application'
              })().catch(() => 'closed'),
              failurePage.waitFor({ state: 'visible', timeout: 60_000 })
                .then(() => 'startup-failure', () => 'closed'),
            ])
            if (outcome === 'closed') throw new Error('desktop runtime: window closed before startup completed')
            if (outcome === 'startup-failure') {
              if (options.screenshotPath !== undefined) await page.screenshot({ path: options.screenshotPath })
              const text = await page.locator('body').innerText()
              if (/DSH local build|DSH 本地构建/u.test(text)) {
                throw new Error('desktop runtime: baseline DSH page appeared after a Hua startup failure')
              }
              throw Object.assign(new Error('desktop runtime: Hua startup failure page replaced the canvas home'), {
                code: 'HUA_PROFILE_STARTUP_PAGE',
              })
            }
            await page.getByRole('heading', { name: /^(Your canvases|你的画布)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
            await page.getByRole('button', { name: /^(New canvas|新建画布)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
            const text = await page.locator('body').innerText()
            if (/DSH local build|DSH 本地构建/u.test(text)) {
              throw new Error('desktop runtime: baseline DSH page appeared instead of the Hua canvas home')
            }
            if (options.screenshotPath !== undefined) await page.screenshot({ path: options.screenshotPath })
            await inspectHistory()
          })(),
        ])
      } finally {
        page.off('console', inspect)
      }
    } finally {
      await app.close()
    }
  } finally {
    if (ownedHome) await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}
