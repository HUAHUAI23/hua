/** 从仓库根目录执行 node --test hua/scripts/web-login.test.mjs，使用已构建的客户端。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

const { chromium, expect } = createRequire(new URL('../e2e/package.json', import.meta.url))('playwright/test')

async function withHost(home, run) {
  const host = spawn(process.execPath, [
    '--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--profile', 'hua-web', '--port', '0', '--no-open',
  ], { env: { ...process.env, HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_MODEL_MODE: 'mock' } })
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

test('正式 profile 首次设密、双设备撤销、改密和重启后重新登录', async () => {
  const browser = await chromium.launch()
  const home = await mkdtemp(join(tmpdir(), 'hua-web-login-'))
  const password = randomBytes(18).toString('hex')
  const replacement = randomBytes(18).toString('hex')
  try {
    const first = await browser.newPage()
    const second = await browser.newPage({ colorScheme: 'dark', viewport: { width: 360, height: 640 } })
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
    for (const value of [password, replacement, ...(await first.context().cookies()).map(item => item.value)]) {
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
    })
  } finally {
    await browser.close()
    await rm(home, { recursive: true, force: true })
  }
})
