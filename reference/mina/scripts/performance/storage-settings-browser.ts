import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py.')
// Compile the production CSS from current source; Vite and environment files
// run inside the launcher's empty network and masked environment boundary.
if (!process.argv.includes('--reuse-css')) {
  const build = Bun.spawn(['bun', '--no-env-file', 'node_modules/vite/bin/vite.js', 'build'], { cwd: 'apps/web', stdout: 'pipe', stderr: 'pipe' })
  const logs = Promise.all([new Response(build.stdout).text(), new Response(build.stderr).text()])
  if (await build.exited !== 0) throw new Error((await logs).join('\n'))
  await logs
}
const cssFile = (await readdir('apps/web/dist/assets')).find(name => /^index-.*\.css$/.test(name))
if (!cssFile) throw new Error('Missing production CSS')
const bundle = await Bun.build({ entrypoints: ['apps/web/src/test/storage-settings-browser.fixture.tsx'], target: 'browser',
  define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('production') } })
if (!bundle.success) throw new Error(bundle.logs.map(String).join('\n'))
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
  const path = new URL(request.url).pathname
  if (path === '/bundle.js') return new Response(bundle.outputs[0], { headers: { 'Content-Type': 'application/javascript' } })
  if (path === '/style.css') return new Response(Bun.file(`apps/web/dist/assets/${cssFile}`), { headers: { 'Content-Type': 'text/css' } })
  if (path.startsWith('/fonts/') && !path.includes('..')) return new Response(Bun.file('apps/web/public' + path))
  if (path.startsWith('/api')) throw new Error('The editor fixture must not make API calls')
  return new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/bundle.js"></script></body>', { headers: { 'Content-Type': 'text/html' } })
} })
let executablePath: string | undefined
const cache = '/home/ubuntu/.cache/ms-playwright'
for (const name of (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().reverse()) {
  for (const suffix of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
    const path = join(cache, name, suffix)
    if (await Bun.file(path).exists()) { executablePath = path; break }
  }
  if (executablePath) break
}
if (!executablePath) { await server.stop(true); throw new Error('Local Chromium required; no browser downloads.') }
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-background-networking'] })

await mkdir('test-results/storage-settings', { recursive: true })
const measurements: unknown[] = []
try {
  for (const locale of ['zh-Hans', 'en']) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort())
    await page.goto(`${server.url}?locale=${locale}&theme=${theme}`)
    const en = locale === 'en'
    const mediaTab = page.getByRole('tab', { name: en ? 'Media cleanup' : '媒体清理', exact: true })
    const runtimeTab = page.getByRole('tab', { name: en ? 'Run data' : '运行数据', exact: true })
    const choose = async (id: string, value: string) => {
      await page.locator(`#${id}-preset`).click()
      await page.locator(`[role=option][data-value="${value}"]`).click()
    }
    await mediaTab.click()
    const media = page.getByRole('tabpanel', { name: en ? 'Media cleanup' : '媒体清理', exact: true })
    const save = () => page.getByRole('button', { name: en ? 'Save policy' : '保存策略', exact: true })
    const screenshot = async (name: string) => {
      // Expand only the scroll container for a complete review artifact, then restore the real shell.
      const shell = page.locator('#root > div')
      await shell.evaluate(el => { el.style.height = 'auto'; el.scrollTop = 0 })
      await page.screenshot({ path: `test-results/storage-settings/${name}-${locale}-${theme}.png`, fullPage: true })
      await shell.evaluate(el => { el.style.removeProperty('height') })
    }
    await page.getByRole('heading', { name: en ? 'Deleted media' : '已删除的媒体' }).waitFor()
    if (!await save().isDisabled()) throw new Error('Unchanged settings must not be submitted')
    await choose('storage-grace-days', 'custom')
    await page.locator('#storage-grace-days').fill('45')
    await page.locator('#storage-grace-days').press('Tab')
    // Switching between real tabs must retain both drafts.
    await runtimeTab.click()
    await page.getByRole('heading', { name: en ? 'Run data retention' : '运行数据保存', exact: true }).waitFor()
    await choose('retention-callRequests', 'forever')
    if (await page.locator('#retention-callRequests').count()) throw new Error('Forever must hide the numeric input')
    await choose('retention-callRequests', 'custom')
    await page.locator('#retention-callRequests').fill('46')
    await page.locator('#retention-callRequests').press('Tab')
    await mediaTab.click()
    if (await page.locator('#storage-grace-days').inputValue() !== '45') throw new Error('Media draft lost on tab switch')
    await save().click()
    await page.waitForFunction(() => window.storageFixture.requests.some(r => r.method === 'PUT' && r.path === '/api/admin/storage/policy'))
    const savedMedia = await page.evaluate(() => window.storageFixture.requests.find(r => r.method === 'PUT' && r.path === '/api/admin/storage/policy')?.body as { trashGraceDays: number; expectedRevision: number })
    if (savedMedia.trashGraceDays !== 45 || savedMedia.expectedRevision !== 0) throw new Error('Incorrect media save payload')
    // Custom fields and their step buttons must disable with overage cleanup.
    await choose('storage-overage-grace', 'custom')
    const overage = media.getByRole('switch').nth(1)
    await overage.click()
    if (!await page.locator('#storage-overage-grace').isDisabled() || !await page.locator('#storage-overage-grace-preset').isDisabled()) throw new Error('Disabled cleanup still permits editing')
    await page.getByRole('button', { name: en ? 'Discard changes' : '放弃修改', exact: true }).click()
    await choose('storage-grace-days', 'custom')
    await page.locator('#storage-grace-days').fill('47')
    await page.locator('#storage-grace-days').press('Tab')
    await page.evaluate(() => window.storageFixture.refreshMedia())
    await page.getByRole('button', { name: en ? 'Load latest settings' : '载入最新设置' }).waitFor()
    if (await page.locator('#storage-grace-days').inputValue() !== '47' || !await save().isDisabled()) throw new Error('Media revision conflict overwrote the draft')
    await page.getByRole('button', { name: en ? 'Load latest settings' : '载入最新设置' }).click()
    // Cleanup remains a two-step operation; cancel must never send a request.
    await page.getByRole('button', { name: en ? 'Run cleanup now' : '立即清理', exact: true }).click()
    const dialog = page.getByRole('alertdialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: en ? 'Cancel' : '取消', exact: true }).click()
    if (await page.evaluate(() => window.storageFixture.requests.some(r => r.method === 'POST'))) throw new Error('Cancel performed cleanup')
    await page.getByRole('button', { name: en ? 'Run cleanup now' : '立即清理', exact: true }).click()
    await dialog.getByRole('button', { name: en ? 'Confirm' : '确认', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    if (await page.evaluate(() => window.storageFixture.requests.filter(r => r.method === 'POST' && r.path.endsWith('/cleanup/runs')).length) !== 1) throw new Error('Confirmed cleanup was not submitted exactly once')
    await screenshot('media')
    await page.setViewportSize({ width: 390, height: 844 })
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('Media mobile overflow')
    await screenshot('media-mobile')
    await page.setViewportSize({ width: 1200, height: 900 })
    await runtimeTab.click()
    if (await page.locator('#retention-callRequests').inputValue() !== '46') throw new Error('Runtime draft lost on tab switch')
    if (await page.locator('#retention-intervalMinutes').count()) throw new Error('Advanced schedule must start collapsed')
    await page.locator('#retention-enabled-failedDiagnostics').click()
    await page.getByRole('button', { name: en ? 'Cleanup schedule' : '清理节奏', exact: true }).click()
    await page.locator('#retention-intervalMinutes').fill('15')
    await page.locator('#retention-intervalMinutes').press('Tab')
    await save().click()
    await page.waitForFunction(() => window.storageFixture.requests.some(r => r.method === 'PUT' && r.path.endsWith('/runtime/policy')))
    const savedRuntime = await page.evaluate(() => window.storageFixture.requests.find(r => r.method === 'PUT' && r.path.endsWith('/runtime/policy'))?.body as { policy: { intervalMinutes: number; rules: { callRequests: { days: number }; failedDiagnostics: { enabled: boolean } } }; expectedRevision: number })
    if (savedRuntime.policy.rules.callRequests.days !== 46 || savedRuntime.policy.intervalMinutes !== 15 || savedRuntime.policy.rules.failedDiagnostics.enabled || savedRuntime.expectedRevision !== 0) throw new Error('Incorrect runtime save payload')
    await choose('retention-callRequests', 'custom')
    await page.locator('#retention-callRequests').fill('48')
    await page.locator('#retention-callRequests').press('Tab')
    await page.evaluate(() => window.storageFixture.refreshRuntime())
    await page.getByRole('button', { name: en ? 'Load latest settings' : '载入最新设置' }).waitFor()
    if (await page.locator('#retention-callRequests').inputValue() !== '48' || !await save().isDisabled()) throw new Error('Runtime revision conflict overwrote the draft')
    await page.getByRole('button', { name: en ? 'Load latest settings' : '载入最新设置' }).click()
    await page.locator('#retention-intervalMinutes').waitFor()
    const style = await page.getByRole('heading', { name: en ? 'Run data retention' : '运行数据保存', exact: true }).evaluate(el => ({
      fontSize: getComputedStyle(el).fontSize, fontWeight: getComputedStyle(el).fontWeight,
    }))
    const control = await page.locator('#retention-callRequests-preset').evaluate(el => ({
      height: getComputedStyle(el).height, radius: getComputedStyle(el).borderRadius,
      iconWidth: getComputedStyle(el.querySelector('svg')!).width, strokeWidth: getComputedStyle(el.querySelector('svg')!).strokeWidth,
    }))
    if (style.fontSize !== '14px' || style.fontWeight !== '600' || control.height !== '32px' || control.radius !== '6px' || control.iconWidth !== '16px' || control.strokeWidth !== '1.75px') throw new Error(JSON.stringify({ style, control }))
    if (await page.locator('input[type=number]').count()) throw new Error('Native number input')
    await screenshot('runtime')
    await page.setViewportSize({ width: 390, height: 844 })
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('Runtime mobile overflow')
    await screenshot('runtime-mobile')
    await mediaTab.click()
    await page.evaluate(async () => { window.storageFixture.emptyPreview = true; await window.storageFixture.refetch() })
    if (!await page.getByRole('button', { name: en ? 'Run cleanup now' : '立即清理', exact: true }).isDisabled()) throw new Error('Empty preview permits cleanup')
    await page.evaluate(async () => { window.storageFixture.failPreview = true; window.storageFixture.failRuns = true; await window.storageFixture.refetch() })
    await page.getByText(en ? 'Media cleanup preview is unavailable. Try again shortly.' : '暂时无法加载媒体清理预览，请稍后重试。', { exact: true }).waitFor()
    await page.getByText(en ? 'Cleanup history is unavailable. Try again shortly.' : '暂时无法加载清理记录，请稍后重试。', { exact: true }).waitFor()
    if (errors.length) throw new Error(errors.join('\n'))
    measurements.push({ locale, theme, style, control, mobileOverflow: false, mediaCustomDays: savedMedia.trashGraceDays,
      runtimeCustomDays: savedRuntime.policy.rules.callRequests.days, draftsSurviveTabs: true, revisionConflictsProtected: true, cleanupCancelSafe: true, confirmedCleanup: true })
    await page.close()
  }
} finally { await browser.close(); await server.stop(true) }
const evidence = { passed: true, measurements, databaseConnections: 0, realAiCalls: 0, externalNetwork: 'blocked by offline launcher' }
await Bun.write('test-results/storage-settings/results.json', JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify(evidence))
