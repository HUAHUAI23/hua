/** 从仓库根目录执行 node --test hua/scripts/web-login.test.mjs，使用已构建的客户端。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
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
      if (!line.startsWith('Hua: ')) continue
      const url = new URL(line.slice('Hua: '.length))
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

// 在新增连接弹窗中完成授权。打开管理页不应丢失已输入的密钥。
async function saveWithConsent(page, origin, home, consent, secret) {
  await page.goto(origin)
  await page.getByRole('button', { name: /^(Settings|设置)$/ }).first().click()
  const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
  await settings.getByRole('button', { name: /^(Generation models|生成模型)$/ }).click()
  await settings.getByRole('button', { name: /^(Add connection|新增连接)$/ }).first().click()
  const dialog = page.getByRole('dialog', { name: /^(Add connection|新增连接)$/ })
  const next = dialog.getByRole('button', { name: /^(Continue|继续)$/ })
  await dialog.getByRole('radio', { name: /^(Images|图片)/ }).click()
  await next.click()
  await dialog.getByRole('radio', { name: /^Volcengine/ }).click()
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

test('正式 profile 首次设密、凭据保护、双设备撤销、改密和重启后重新登录', async () => {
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
      await first.getByLabel('新密码', { exact: true }).fill(password)
      await first.getByLabel('再次输入新密码').fill(password)
      await submit(first, '设置密码并进入')
      await expect(first).toHaveURL(origin + '/')
      await expect.poll(() => first.evaluate(() => window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind)).toBe('browse')
      await second.goto(origin)
      await expect(second.getByRole('heading')).toHaveText('登录 Hua')
      await second.getByLabel('密码').fill(password)
      await submit(second, '登录')
      await expect(second).toHaveURL(origin + '/')
      await first.goto(origin + '/auth')
      await expect(first.getByRole('heading', { name: '凭据保护' })).toBeVisible()
      const consent = '同意使用文件主密钥'
      if (await first.getByRole('button', { name: consent }).isVisible()) {
        fileMode = true
        const key = join(home, '.config', 'hua-web', 'master.key')
        await assert.rejects(stat(key), { code: 'ENOENT' })
        await expect(first.getByText(/只保护单独泄露的密文/u)).toBeVisible()
        await second.goto(origin + '/auth')
        await expect(second.getByRole('button', { name: consent })).toBeVisible()
        await saveWithConsent(first, origin, home, consent, secret)
        assert.equal((await stat(key)).mode & 0o777, 0o600)
        await submit(second, consent)
        await expect(second.getByRole('alert')).toContainText('未能确认')
        await expect(second.getByRole('button', { name: consent })).toHaveCount(0)
      }
      await submit(first, '退出其他设备')
      await expect(first.getByRole('alert')).toHaveText('其他设备已退出')
      await second.goto(origin)
      await expect(second.getByRole('heading')).toHaveText('登录 Hua')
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
      await expect(first.getByRole('heading')).toHaveText('登录 Hua')
      await first.getByLabel('密码').fill(password)
      await submit(first, '登录')
      await expect(first.getByRole('alert')).toContainText('密码错误')
      await first.getByLabel('密码').fill(replacement)
      await submit(first, '登录')
      await expect(first).toHaveURL(origin + '/')
      if (fileMode) {
        await first.goto(origin + '/auth')
        await expect(first.getByText(/已启用文件主密钥/u)).toBeVisible()
        await chmod(join(home, '.config', 'hua-web', 'master.key'), 0o640)
        await first.reload()
        await expect(first.getByText(/恢复原主密钥/u)).toBeVisible()
        await expect(first.getByRole('button', { name: '同意使用文件主密钥' })).toHaveCount(0)
      }
    })
  } finally {
    await browser.close()
    await rm(home, { recursive: true, force: true })
  }
})
