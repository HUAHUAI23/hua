import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { RUNTIME_RETENTION_READINESS } from '../../packages/contracts/src/modules/storage/runtime-retention.schemas'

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
const bundle = await Bun.build({ entrypoints: ['apps/web/src/test/runtime-retention-browser.fixture.tsx'], target: 'browser',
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
await mkdir('test-results/runtime-retention', { recursive: true })
const measurements: unknown[] = []
try {
  for (const locale of ['zh-Hans','en']) for (const theme of ['light','dark']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.url}?locale=${locale}&theme=${theme}`)
    const title = page.getByRole('heading', { name: locale === 'en' ? 'Run data retention' : '运行数据保存', exact: true })
    await title.waitFor()
    const diagnosticNotice = page.getByRole('status').filter({ hasText: locale === 'en' ? 'Diagnostic details have expired' : '诊断详情已过期' })
    await diagnosticNotice.waitFor()
    const noticeStyle = await diagnosticNotice.evaluate(element => ({
      fontSize: getComputedStyle(element.querySelector('[data-slot="alert-title"]')!).fontSize,
      iconWidth: getComputedStyle(element.querySelector('svg')!).width,
    }))
    if (noticeStyle.fontSize !== '12px' || noticeStyle.iconWidth !== '16px') throw new Error(`Availability style drift: ${JSON.stringify(noticeStyle)}`)
    if (await page.locator('input[type=number]').count()) throw new Error('Native number inputs are not allowed')
    const readyCategories = Object.values(RUNTIME_RETENTION_READINESS).filter(Boolean).length
    if (await page.getByRole('switch').count() !== readyCategories) throw new Error('Only verified categories may enable cleanup')
    // Presets, permanent mode, exact custom input, dirty-state preservation and CAS conflict.
    const choose = async (value: string) => {
      await page.locator('#retention-callRequests-preset').click()
      await page.locator(`[role=option][data-value="${value}"]`).click()
    }
    await choose('forever')
    if (await page.locator('#retention-callRequests').count()) throw new Error('Permanent mode must hide the numeric input')
    await choose('custom')
    const input = page.locator('#retention-callRequests')
    await input.fill('45'); await input.press('Tab')
    const save = page.getByRole('button', { name: locale === 'en' ? 'Save policy' : '保存策略', exact: true })
    await save.click()
    const saved = await page.evaluate(() => window.retentionFixture.saved.at(-1))
    if (saved?.policy.rules.callRequests.days !== 45 || saved.revision !== 1) throw new Error('Custom duration was not saved exactly')
    await input.fill('46'); await input.press('Tab')
    await page.evaluate(() => window.retentionFixture.refresh())
    await page.getByRole('button', { name: locale === 'en' ? 'Load latest settings' : '载入最新设置' }).waitFor()
    if (await input.inputValue() !== '46' || !await save.isDisabled()) throw new Error('Refetch overwrote draft or allowed stale CAS')
    const computed = await title.evaluate(element => {
      const style = getComputedStyle(element)
      return { fontSize: style.fontSize, fontWeight: style.fontWeight, color: style.color }
    })
    const controlIcon = await page.locator('#retention-callRequests-preset svg').evaluate(element => ({
      iconWidth: getComputedStyle(element).width, strokeWidth: getComputedStyle(element).strokeWidth,
    }))
    if (computed.fontSize !== '14px' || computed.fontWeight !== '600' || controlIcon.iconWidth !== '16px' || controlIcon.strokeWidth !== '1.75px') throw new Error(`Style drift: ${JSON.stringify({ ...computed, ...controlIcon })}`)
    await page.getByRole('button', { name: locale === 'en' ? 'Load latest settings' : '载入最新设置' }).click()
    await page.screenshot({ path: `test-results/runtime-retention/${locale}-${theme}.png`, fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    if (overflow || errors.length) throw new Error(JSON.stringify({ overflow, errors }))
    measurements.push({ locale, theme, ...computed, ...controlIcon, diagnosticNotice: noticeStyle, mobileOverflow: overflow, customDays: saved.policy.rules.callRequests.days,
      permanentMode: true, staleDraftProtected: true, cleanupSwitches: readyCategories })
    await page.close()
  }
} finally { await browser.close(); await server.stop(true) }
const evidence = { passed: true, measurements, databaseConnections: 0, realAiCalls: 0, externalNetwork: 'blocked by offline launcher' }
await Bun.write('test-results/runtime-retention/results.json', JSON.stringify(evidence,null,2) + '\n')
console.log(JSON.stringify(evidence))
