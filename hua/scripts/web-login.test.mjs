/** 从仓库根目录执行 node --test hua/scripts/web-login.test.mjs，使用已构建的客户端。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync } from 'node:fs'
import { chmod, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

const { chromium, expect } = createRequire(new URL('../e2e/package.json', import.meta.url))('playwright/test')

async function withHost(home, run) {
  const host = spawn(process.execPath, [
    '--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--profile', 'hua-web', '--port', '0', '--no-open',
  ], { env: { ...process.env, HOME: home, HUA_HOME: join(home, 'data'), DSH_HOME: join(home, 'data', 'dsh'), HUA_MODEL_MODE: 'mock' } })
  const closed = once(host, 'close')
  const timeout = setTimeout(() => host.kill('SIGKILL'), 120_000)
  let output = ''
  for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => { output += chunk.toString() })
  try {
    for await (const line of createInterface({ input: host.stdout })) {
      if (!line.startsWith('hua: ')) continue
      const url = new URL(line.slice('hua: '.length))
      assert.equal(url.hostname, '127.0.0.1')
      assert.equal(url.search, '')
      await run(url.origin)
      return output
    }
    throw new Error('浏览器版未能启动')
  } finally {
    host.kill()
    await closed
    clearTimeout(timeout)
  }
}

async function submit(page, name) {
  await Promise.all([page.waitForEvent('domcontentloaded'), page.getByRole('button', { name, exact: true }).click()])
}

async function capture(page, name) {
  if (process.env.HUA_WEB_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.HUA_WEB_SCREENSHOTS, name + '.png'), fullPage: true })
  }
}

async function checkPage(page, name) {
  await expect(page.locator('.brand')).toHaveText('hua')
  await expect(page.locator('.brand svg')).toBeVisible()
  await expect(page).toHaveTitle(/ · hua$/u)
  await expect(page.getByText(/助手的文件读写、命令和电脑操作作用于部署 hua 的电脑/u)).toBeVisible()
  if (name === 'account') await expect(page.getByRole('link', { name: '返回 hua', exact: true })).toHaveAttribute('href', '/')
  const original = page.viewportSize()
  const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('body')).toHaveCSS('background-color', colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
    await capture(page, name + '-' + colorScheme)
  }
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
  for (const width of [360, 819, 820]) {
    await page.setViewportSize({ width, height: 640 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await page.setViewportSize(original)
}

async function models(page, origin) {
  await page.goto(origin)
  await page.getByRole('button', { name: /^(Settings|设置)$/ }).first().click()
  const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
  await settings.getByRole('button', { name: /^(Generation services|生成服务)$/ }).click()
  return settings
}

// 在新增连接弹窗中完成授权。打开管理页不应丢失已输入的密钥。
async function saveWithConsent(page, origin, home, consent, secret) {
  const settings = await models(page, origin)
  await settings.getByRole('button', { name: /^(Add service|添加服务)$/ }).first().click()
  const dialog = page.getByTestId('connection-dialog')
  const next = dialog.getByRole('button', { name: /^(Continue|继续)$/ })
  await dialog.getByRole('radio', { name: /^(Volcengine|火山引擎)/ }).click()
  await next.click()
  const key = dialog.getByLabel(/^(API key|API 密钥)$/)
  const save = dialog.getByRole('button', { name: /^(Save connection|保存连接)$/ })
  await key.fill(secret)
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('/auth')
  await assert.rejects(stat(join(home, '.config', 'hua-web', 'master.key')), { code: 'ENOENT' })
  const popup = page.waitForEvent('popup')
  await dialog.locator('a[href="/auth"]').click()
  const auth = await popup
  await submit(auth, consent)
  await expect(auth.getByRole('alert')).toContainText('已启用文件主密钥')
  await auth.close()
  await expect(key).toHaveValue(secret)
  await save.click()
  await expect(dialog.getByTestId('connection-test-result')).toBeVisible({ timeout: 15_000 })
  assert.ok(!(await readFile(join(home, 'data', 'credentials.enc'))).includes(secret))
  await assert.rejects(stat(join(home, 'data', 'dsh', '.credentials.yaml')), { code: 'ENOENT' })
  await page.goto(origin + '/auth')
}

test('正式 profile 首次设密、无用户总线时确认保存、双设备撤销、改密、重启读取与重设', async () => {
  const browser = await chromium.launch()
  const home = await mkdtemp(join(tmpdir(), 'hua-web-login-'))
  const password = randomBytes(18).toString('hex')
  const secret = randomBytes(18).toString('hex')
  const replacement = randomBytes(18).toString('hex')
  try {
    const first = await browser.newPage()
    const second = await browser.newPage({ colorScheme: 'dark', viewport: { width: 360, height: 640 } })
    let fileMode = false
    const output = await withHost(home, async origin => {
      await first.goto(origin)
      await expect(first.getByRole('heading')).toHaveText('设置访问密码')
      await checkPage(first, 'setup')
      await first.getByLabel('新密码', { exact: true }).fill(password)
      await first.getByLabel('再次输入新密码').fill(password)
      await submit(first, '设置密码并进入')
      await expect(first).toHaveURL(origin + '/')
      await expect.poll(() => first.evaluate(() => window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind)).toBe('browse')
      await second.goto(origin)
      await expect(second.getByRole('heading')).toHaveText('登录 hua')
      await checkPage(second, 'login')
      await second.getByLabel('密码').fill(password)
      await submit(second, '登录')
      await expect(second).toHaveURL(origin + '/')
      await first.goto(origin + '/auth')
      await expect(first.getByRole('heading', { name: '模型密钥的保存方式' })).toBeVisible()
      await checkPage(first, 'account')
      const consent = '同意使用文件主密钥'
      // 无用户总线的 Linux 容器必须实际完成保存和重启读取，不能因按钮缺失而跳过。
      const runtime = process.env.XDG_RUNTIME_DIR
      if (process.platform === 'linux' && !process.env.DBUS_SESSION_BUS_ADDRESS
        && !(runtime && lstatSync(join(runtime, 'bus'), { throwIfNoEntry: false }))
        && !lstatSync(`/run/user/${process.getuid()}/bus`, { throwIfNoEntry: false })) {
        await expect(first.getByRole('button', { name: consent })).toBeVisible()
      }
      if (await first.getByRole('button', { name: consent }).isVisible()) {
        fileMode = true
        const key = join(home, '.config', 'hua-web', 'master.key')
        await assert.rejects(stat(key), { code: 'ENOENT' })
        await expect(first.getByText(/只保护单独泄露的密文/u)).toBeHidden()
        await first.getByText('详细说明').click()
        await expect(first.getByText(/只保护单独泄露的密文/u)).toBeVisible()
        await second.goto(origin + '/auth')
        await expect(second.getByRole('button', { name: consent })).toBeVisible()
        await capture(second, 'consent')
        await saveWithConsent(first, origin, home, consent, secret)
        assert.equal((await stat(key)).mode & 0o777, 0o600)
        await submit(second, consent)
        await expect(second.getByRole('alert')).toContainText('未能确认')
        await expect(second.getByRole('button', { name: consent })).toHaveCount(0)
      }
      await submit(first, '退出其他设备')
      await expect(first.getByRole('alert')).toHaveText('其他设备已退出')
      await second.goto(origin)
      await expect(second.getByRole('heading')).toHaveText('登录 hua')
      await first.getByLabel('当前密码').fill(password)
      await first.getByLabel('新密码', { exact: true }).fill(replacement)
      await first.getByLabel('再次输入新密码').fill(replacement)
      await submit(first, '修改密码并退出其他设备')
      await expect(first.getByRole('alert')).toContainText('密码已修改')
    })
    for (const value of [password, replacement, secret, ...(await first.context().cookies()).map(item => item.value)]) {
      assert.ok(!output.includes(value), '日志不应含密码或登录凭据')
    }
    await withHost(home, async origin => {
      await first.goto(origin)
      await expect(first.getByRole('heading')).toHaveText('登录 hua')
      await first.getByLabel('密码').fill(password)
      await submit(first, '登录')
      await expect(first.getByRole('alert')).toContainText('密码错误')
      await first.getByLabel('密码').fill(replacement)
      await submit(first, '登录')
      await expect(first).toHaveURL(origin + '/')
      if (fileMode) {
        const settings = await models(first, origin)
        await settings.getByRole('button', { name: /^(Volcengine|火山引擎)/ }).click()
        await expect(settings.getByText('••••' + secret.slice(-4), { exact: false }).first()).toBeVisible()
        await first.goto(origin + '/auth')
        await expect(first.getByText(/已启用文件主密钥/u)).toBeVisible()
        await chmod(join(home, '.config', 'hua-web', 'master.key'), 0o640)
        await first.reload()
        await expect(first.getByText(/恢复原主密钥/u)).toBeVisible()
        await expect(first.getByRole('button', { name: '同意使用文件主密钥' })).toHaveCount(0)
        await first.getByText('放弃已保存的密钥，重新设置').click()
        await capture(first, 'recovery')
        await first.setViewportSize({ width: 360, height: 640 })
        await first.emulateMedia({ colorScheme: 'dark' })
        assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await first.getByLabel('重新输入登录密码').fill(replacement)
        await first.getByRole('checkbox', { name: '我确认放弃已保存的密钥' }).check()
        await submit(first, '确认重新设置')
        await expect(first.getByRole('alert')).toContainText('旧凭据已留存')
        const backup = (await readdir(join(home, 'data'))).find(file => file.startsWith('credentials-backup-'))
        assert.ok(backup)
        for (const file of ['credentials.enc', 'credentials.source']) {
          assert.ok((await stat(join(home, 'data', backup, file))).isFile())
          await assert.rejects(stat(join(home, 'data', file)), { code: 'ENOENT' })
        }
        await capture(first, 'reset')
        await first.setViewportSize({ width: 1280, height: 720 })
        await submit(first, '同意使用文件主密钥')
        await expect(first.getByRole('alert')).toContainText('已启用文件主密钥')
        const after = await models(first, origin)
        await after.getByRole('button', { name: /^(Volcengine|火山引擎)/ }).click()
        await expect(after.getByRole('heading', { name: /^(Volcengine|火山引擎)/ }).first()).toBeVisible()
        await expect(after.getByText('••••' + secret.slice(-4), { exact: false })).toHaveCount(0)
      }
    })
  } finally {
    await browser.close()
    await rm(home, { recursive: true, force: true })
  }
})
