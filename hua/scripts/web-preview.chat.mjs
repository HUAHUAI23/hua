/** 从仓库根目录运行 node hua/scripts/web-preview.chat.mjs，使用已打包的预览插件和本地模拟模型。 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

const { chromium, expect } = createRequire(new URL('../e2e/package.json', import.meta.url))('playwright/test')

async function preview(home, browser, patches, run) {
  const host = spawn(process.execPath, [
    '--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'hua', '--patch', 'hua/scripts/web-preview.patch.yml',
    '--patch', 'apps/web/tests/pin-browse-picker.overlay.yml', ...patches,
    '--host', '127.0.0.1', '--port', '0', '--no-open',
  ], {
    env: { ...process.env, HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_PREVIEW_OPENAI_KEY: '', HUA_MODEL_MODE: 'mock' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(host, 'close')
  const timeout = setTimeout(() => host.kill(), 90_000)
  try {
    for await (const line of createInterface({ input: host.stdout })) {
      if (!line.startsWith('dsh web: ')) continue
      clearTimeout(timeout)
      const page = await browser.newPage({ locale: 'zh-CN' })
      try {
        await page.goto(line.slice('dsh web: '.length))
        await run(page)
        return
      } finally {
        await page.close()
      }
    }
    throw new Error('预览服务未能启动')
  } finally {
    clearTimeout(timeout)
    host.kill()
    await closed
  }
}

test('无账号预览保留草稿，添加连接后能在原失败会话中发送', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hua-preview-'))
  const server = createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}')
      return
    }
    const chunk = {
      id: 'preview', object: 'chat.completion.chunk', created: 1, model: 'preview-chat',
      choices: [{ index: 0, delta: { role: 'assistant', content: '预览回复' }, finish_reason: 'stop' }],
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
  })
  let browser
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    browser = await chromium.launch()
    const draft = '[data-composer-input]'
    // 重现旧版没有发送检查时留下的失败轮次。
    const patch = join(home, 'legacy.yml')
    await writeFile(patch, '- id: hua-ui-settings-models\n  disabled: true\n')
    await preview(home, browser, ['--patch', patch], async page => {
      await page.getByText('新会话', { exact: true }).first().click()
      await page.locator(draft).fill('上次未发送成功')
      await page.locator(draft).press('Enter')
      await expect(page.getByText('本轮运行失败')).toBeVisible()
    })

    await preview(home, browser, [], async page => {
      const button = name => page.getByRole('button', { name, exact: true })
      await page.getByText('上次未发送成功', { exact: true }).first().click()
      await expect(page.getByText(/当前助手模型不可用/u)).toBeVisible()
      await expect(page.getByText(/NO_ADAPTER|no adapter registered/u)).toHaveCount(0)
      await expect(button('设置对话和写作模型')).toBeVisible()
      const input = page.locator(draft)
      await input.fill('保留这条消息')
      await input.press('Enter')
      await expect(button('发送消息')).toBeDisabled()
      await expect(input).toHaveText('保留这条消息')
      await button('设置助手模型').click()
      await expect(page.getByText(/^还没有连接。添加自己的密钥/u)).toBeVisible()
      await expect(page.locator('[data-capability="llm"]')).toHaveCount(0)
      await button('新增连接').click()
      const dialog = page.getByRole('dialog', { name: '新增连接' })
      await dialog.getByRole('radio', { name: /^OpenAI compatible/u }).click()
      await button('继续').click()
      await dialog.getByLabel('地址', { exact: true }).fill(`http://127.0.0.1:${server.address().port}/v1`)
      await dialog.getByLabel('API 密钥', { exact: true }).fill('local-test-only')
      await dialog.getByRole('button', { name: /^可用模型/u }).click()
      await page.getByRole('searchbox').fill('preview-chat')
      await page.getByRole('menuitem', { name: /preview-chat/u }).click()
      await button('保存连接').click()
      await button('完成').click()
      await page.keyboard.press('Escape')
      await expect(input).toHaveText('保留这条消息')
      await expect(button('发送消息')).toBeEnabled()
      await button('发送消息').click()
      const conversation = page.getByLabel('对话', { exact: true })
      await expect(conversation.getByText('预览回复', { exact: true })).toBeVisible({ timeout: 15_000 })
      await expect(conversation.getByText('上次未发送成功', { exact: true })).toBeVisible()
      await expect(conversation.getByText('保留这条消息', { exact: true })).toBeVisible()
    })
  } finally {
    await browser?.close()
    server.close()
    await rm(home, { recursive: true, force: true })
  }
})
