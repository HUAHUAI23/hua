/** 首次使用与出错后的恢复，桌面操作只走用户界面。 */
import { createServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { closeConnectionResult } from './helpers/product-ui.ts'

async function chinese(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('button', { name: 'General', exact: true }).click()
  await settings.getByRole('button', { name: 'English', exact: true }).click()
  await page.getByRole('menuitem', { name: '中文' }).click()
  await page.keyboard.press('Escape')
}

async function shot(page: Page, name: string) {
  await page.mouse.move(1, 1)
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
}

test('没有账号或密钥时从草稿设置两类模型，首次连接后直接发送原草稿，手选模型失效时暂停发送', async () => {
  test.setTimeout(150_000)
  const prompt = '给雨后的山茶花写一段旁白'
  const answer = '雨停了，山茶花瓣上还留着一滴水。'
  const chats: string[] = []
  let reply: number | 'offline' | 'timeout' = 401
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/v1/chat/completions') {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => { body += chunk })
      request.on('end', () => {
        chats.push(body)
        const chunk = {
          id: 'first-use', object: 'chat.completion.chunk', created: 1, model: 'chat-latest',
          choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
      })
      return
    }
    if (reply === 'offline') {
      request.socket.destroy()
      return
    }
    if (reply === 'timeout') return
    response.writeHead(reply, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(reply === 200 ? { data: [] } : { error: { message: 'Provider failure' } }))
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing provider port')
    const relayUrl = `http://127.0.0.1:${address.port}/v1`
    await withApp(async ({ page, home, resizeWindow }) => {
      await resizeWindow(1440, 900)
      await chinese(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await expect(button('新建画布')).toBeEnabled()
      await expect(page.getByText(/设置 → 助手模型.*设置 → 生成模型/u)).toBeVisible()
      await shot(page, 'home')
      await mkdir(join(home, 'drafts'))
      await button('新建会话').first().click()
      await button('选择工作区').click()
      await page.getByText('drafts', { exact: true }).click()
      await button('打开').click()
      const draft = page.locator('[data-composer-input][contenteditable=true]')
      await expect(button('发送消息')).toBeDisabled()
      await expect(page.getByText('还没有可用的助手模型，请先配置再发送。')).toBeVisible()
      await shot(page, 'no-model')
      await button('设置对话和写作模型').click()
      await expect(page.getByText(/^还没有连接。添加自己的密钥后即可用于助手/u)).toBeVisible()
      await button('远程连接').click()
      const remote = page.getByRole('dialog', { name: '设置' })
      await expect(remote.getByRole('button', { name: '设置对话和写作模型' })).toBeVisible()
      await shot(page, 'remote')
      await remote.getByRole('button', { name: '设置对话和写作模型' }).click()
      await expect(page.getByText(/^还没有连接。添加自己的密钥后即可用于助手/u)).toBeVisible()
      await button('新增连接').click()
      const dialog = page.getByRole('dialog', { name: '新增连接' })
      await dialog.getByRole('radio', { name: /^OpenAI GPT/u }).click()
      await button('继续').click()
      await dialog.getByRole('radio', { name: /^中转站/u }).click()
      await dialog.getByLabel('地址', { exact: true }).fill(relayUrl)
      await dialog.getByLabel('API 密钥', { exact: true }).fill('local-test-only')
      await button('保存连接').click()
      await expect(dialog.getByTestId('connection-test-result')).toHaveText('密钥无效，请检查后重新填写。')
      await shot(page, 'invalid')
      await closeConnectionResult(dialog)
      await button('返回').click()
      await draft.fill(prompt)
      await expect(button('发送消息')).toBeDisabled()
      await shot(page, 'draft-light')
      await button('设置').click()
      await button('助手模型').click()
      for (const [mode, message] of [
        [402, /余额不足，请到服务商处充值/u],
        ['offline', /连接失败或服务商响应超时/u],
        ['timeout', /连接失败或服务商响应超时/u],
        [200, /^已验证$/u],
      ] as const) {
        reply = mode
        await button('测试连接').click()
        if (mode === 'timeout') await expect(button('测试连接')).toBeDisabled()
        await expect(button('测试连接')).toBeEnabled()
        await expect(page.getByText(message)).toBeVisible()
        await shot(page, String(mode))
      }
      await button('通用').click()
      await button('深色').click()
      await button('远程连接').click()
      await shot(page, 'remote-dark')
      await resizeWindow(1024, 700)
      await shot(page, 'remote-narrow')
      await button('设置图片和视频模型').click()
      await expect(page.getByText(/^还没有连接。添加自己的密钥后即可开始生成/u)).toBeVisible()
      await expect(page.locator('[data-capability="image"]')).toBeVisible()
      await expect(page.locator('[data-capability="video"]')).toBeVisible()
      await shot(page, 'generation')
      await button('返回').click()
      await expect(draft).toHaveText(prompt)
      const initialModel = button('选择模型，当前 Chat Latest')
      await expect(initialModel).toBeVisible()
      await expect(button('发送消息')).toBeEnabled()
      await shot(page, 'draft')
      expect(chats).toHaveLength(0)
      await button('发送消息').click()
      const conversation = page.getByLabel('对话', { exact: true })
      await expect(conversation.getByText(answer, { exact: true })).toBeVisible()
      const delivered = chats.some(body => {
        const { model, messages } = JSON.parse(body) as {
          model: string
          messages: { role: string; content: string | { text?: string }[] }[]
        }
        return model === 'chat-latest' && messages.some(({ role, content }) => role === 'user'
          && (typeof content === 'string' ? content === prompt : content.some(part => part.text === prompt)))
      })
      expect(delivered).toBe(true)
      await expect(page.getByText(/no adapter registered|NO_ADAPTER/iu)).toHaveCount(0)
      await shot(page, 'sent')

      await initialModel.click()
      await page.getByRole('menuitem', { name: /^模型/u }).click()
      await page.getByRole('menuitemradio', { name: /^GPT-4o$/iu }).click()
      await expect(button('选择模型，当前 GPT-4o')).toBeVisible()
      const followUp = '把旁白缩成一句话'
      await draft.fill(followUp)
      await button('设置').click()
      await button('助手模型').click()
      await button('管理连接').click()
      const edit = page.getByRole('dialog', { name: '编辑连接' })
      await edit.getByRole('button', { name: '高级设置' }).click()
      await edit.getByRole('button', { name: /^可用模型/u }).click()
      await page.getByRole('menuitem', { name: 'Chat Latest', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect(edit.getByRole('button', { name: /^可用模型/u })).toContainText('Chat Latest')
      await button('保存连接').click()
      await closeConnectionResult(edit)
      await button('返回').click()
      await expect(page.getByText('请在下方选择可用模型后再发送')).toBeVisible()
      await expect(button('请选择模型')).toBeVisible()
      await expect(button('发送消息')).toBeDisabled()
      const before = chats.length
      await draft.press('Enter')
      await expect(draft).toHaveText(followUp)
      await shot(page, 'reselect')
      expect(chats).toHaveLength(before)
      await expect(page.getByText(/no adapter registered|NO_ADAPTER/iu)).toHaveCount(0)
    }, { models: 'product', imageConnection: false })
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    })
  }
})
