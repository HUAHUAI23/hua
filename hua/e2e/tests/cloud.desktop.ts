/** Desktop product profile against a fresh Cloud API, gateway and worker. */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from '../fixtures.ts'
import { addAssistantConnection, closeConnectionResult, openModelsSettings, openSettings } from '../helpers/product-ui.ts'
import { expandSidebar } from '../helpers/sidebar.ts'
import { openAccount } from '../helpers/account.ts'

async function control(action: 'pay' | 'offline' | 'online' | 'gateway-offline' | 'hold' | 'release') {
  const response = await fetch(`${process.env.HUA_E2E_CONTROL}/${action}`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + process.env.HUA_E2E_TOKEN },
  })
  expect(response.status).toBe(200)
}

async function authorize(verification: string) {
  const url = new URL(verification)
  const user_code = url.searchParams.get('user_code')
  expect(url.origin).toBe(process.env.HUA_ACCOUNT_API_BASE_URL)
  const headers = { Origin: url.origin, 'Content-Type': 'application/json' }
  const phone = '+8613900000000'
  const challenge = await fetch(url.origin + '/auth/sms/code', {
    method: 'POST', headers, body: JSON.stringify({ phone, purpose: 'register', captcha: 'local' }),
  })
  expect(challenge.status).toBe(200)
  const { challenge_id } = await challenge.json() as { challenge_id: string }
  const sms = await fetch(process.env.HUA_E2E_FAKES + '/sms/' + encodeURIComponent(phone))
  expect(sms.status).toBe(200)
  const verified = await fetch(url.origin + '/auth/sms/verify', {
    method: 'POST', headers, body: JSON.stringify({ user_code, challenge_id, code: await sms.text(), confirm_registration: true }),
  })
  expect(verified.status).toBe(200)
  const approved = await fetch(verification, {
    method: 'POST', headers: { Origin: url.origin, Cookie: verified.headers.get('set-cookie')!.split(';')[0]! },
    body: new URLSearchParams({ user_code: user_code! }), redirect: 'manual',
  })
  expect(approved.status).toBe(303)
  return approved.headers.get('location')!
}

const imageModel = 'image/volcengine/doubao-seedream-5-0-pro-260628'
const videoModel = 'video/volcengine/doubao-seedance-2-0-260128'

async function setVideoVendor(page: Page, enabled: boolean) {
  await expandSidebar(page)
  await page.getByRole('button', { name: '插件', exact: true }).first().click()
  await page.locator('[data-plugin-item="hua-generation-vendors"]').getByRole('button').click()
  const toggle = page.locator('[data-plugin-item-detail="hua-generation-vendors"]')
    .getByRole('switch', { name: '火山方舟', exact: true })
  await expect(toggle).toBeChecked({ checked: !enabled })
  await toggle.click()
  if (!enabled) {
    const dialog = page.getByRole('dialog', { name: '停用火山方舟？', exact: true })
    await expect(dialog).toContainText('会暂停 1 个任务')
    await dialog.getByRole('button', { name: '停用', exact: true }).click()
  }
  await expect(toggle).toBeChecked({ checked: enabled })
}

async function newSession(page: Page) {
  await expandSidebar(page)
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
}

async function sendCloudChat(page: Page, prompt: string) {
  // The previous session can still have the same model and an editable composer during navigation.
  const session = page.locator('[data-phase="hero"]')
  await expect(session.locator('[data-conversation-session]')).toHaveAttribute('data-conversation-session', /^session-/u)
  await expect(session.getByRole('button', { name: /选择模型/u })).toContainText('Local chat')
  const input = session.locator('[data-composer-input][contenteditable="true"]')
  await input.fill(prompt)
  await expect(session.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
  await input.press('Enter')
}

async function generate(page: Page, kind: 'image' | 'video', model: string, prompt: string) {
  await page.getByRole('button', { name: '新建节点' }).click()
  await page.locator(`[data-node-kind="${kind}_generation"]`).click()
  const composer = page.getByTestId('generation-composer')
  await composer.getByRole('button', { name: '模型', exact: true }).click()
  await composer.locator(`[data-model-key="${model}"]`).click()
  await composer.getByRole('textbox', { name: '提示词' }).fill(prompt)
  await expect(composer).toContainText('云端 AI')
  await expect(composer).toContainText(kind === 'image' ? '预计 7 额度' : '预计 5 额度')
  await composer.getByTestId('node-run-button').click()
}

function tasks(home: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const rows = db.prepare(`SELECT t.model_key AS model, t.connection_source AS source, t.status,
      json_extract(t.cost_estimate_json, '$.currency') AS currency, json_extract(t.cost_estimate_json, '$.amount') AS estimate,
      t.provider_task_id AS receipt, t.error_code AS error, m.mime FROM gen_tasks t
      LEFT JOIN gen_task_resources r ON r.task_id = t.id AND r.role = 'output'
      LEFT JOIN media_objects m ON m.id = r.media_id AND m.status = 'ready'
      ORDER BY t.created_at`).all()
    if (rows.some(row => row.status === 'failed')) throw new Error(JSON.stringify(rows))
    return rows
  } finally {
    db.close()
  }
}

async function checkBilling(page: Page, count: 2 | 3 | 4) {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: '账号', exact: true }).click()
  const account = settings.getByRole('region', { name: 'hua 账号' })
  await account.getByRole('button', { name: '刷新', exact: true }).click()
  // The product generates a title alongside the first reply. Each uses 20 input and 10 output tokens.
  const charges = [
    ['chat', '-40', '99,960'],
    ['chat', '-40', '99,920'],
    [imageModel, '-7', '99,913'],
    [videoModel, '-5', '99,908'],
  ] as const
  await expect(account.locator('dt', { hasText: /^可用$/u }).locator('+ dd')).toHaveText(charges[count - 1]![2])
  await expect(account.locator('dt', { hasText: /^冻结$/u }).locator('+ dd')).toHaveText('0')
  await account.getByRole('button', { name: '额度流水', exact: true }).click()
  const entries = account.getByRole('list', { name: '额度流水' }).getByRole('listitem')
  await expect(entries).toHaveCount(count + 1)
  await expect(entries.last()).toContainText('+100,000')
  for (const [index, [model, amount, balance]] of charges.slice(0, count).entries()) {
    const entry = entries.nth(count - index - 1)
    await expect(entry).toContainText(model)
    await expect(entry.getByText(amount, { exact: true })).toBeVisible()
    await expect(entry).toContainText('余额 ' + balance)
  }
  await page.keyboard.press('Escape')
}

async function addByok(page: Page) {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: '助手模型' }).click()
  const dialog = await addAssistantConnection(page, {
    kind: 'gpt', relayUrl: process.env.HUA_E2E_FAKES + '/byok/v1', apiKey: 'local-only-test-key',
  })
  await closeConnectionResult(dialog)
  await expect(settings.locator('[data-capability="llm"]').getByRole('button', { name: '我的连接' })).toBeEnabled()
  await page.keyboard.press('Escape')
}

async function expectCloudOnly(page: Page) {
  const settings = await openModelsSettings(page)
  await settings.getByText('hua 云端', { exact: true }).click()
  for (const kind of ['image', 'video', 'llm']) {
    if (kind === 'llm') await settings.getByRole('button', { name: '助手模型' }).click()
    await expect(settings.locator(`[data-capability="${kind}"]`)).toHaveAttribute('data-source', 'cloud')
  }
  await page.keyboard.press('Escape')
  const response = await fetch(process.env.HUA_E2E_FAKES + '/byok/count')
  expect(response.ok).toBe(true)
  expect(await response.json()).toBe(0)
}

async function expectRefusal(page: Page, prompt: string, code: string, message: string) {
  await newSession(page)
  await sendCloudChat(page, prompt)
  const error = page.locator('[data-conversation-content]').getByRole('status').filter({ hasText: code })
  await expect(error).toBeVisible()
  await expect(error).toContainText(message)
  await test.info().attach(code, { body: await error.innerText(), contentType: 'text/plain' })
  await expectCloudOnly(page)
}

test('隔离云端逐笔核对对话和生成费用，重启取回视频，余额不足或断网保留云端来源', async () => {
  await withApp(async ({ page, home, electron, resizeWindow, openCanvas, chat, restart, reopenCanvas }) => {
    const app = electron()
    const account = await openAccount(page, app, resizeWindow)
    const button = (name: string) => account.getByRole('button', { name, exact: true })
    await button('登录').click()
    await expect(button('取消登录')).toBeEnabled()
    const url = await app.evaluate(() => Reflect.get(globalThis, 'huaOpenedUrl') as string)
    const callback = await authorize(url)
    await app.evaluate(({ app: main }, value) => {
      main.emit('open-url', { preventDefault() {} }, value)
    }, callback)
    await expect(account.getByText('免费版')).toBeVisible()
    await button('查看会员与价格').click()
    await expect(account.getByText(/¥99\.00/u).first()).toBeVisible()
    await button('购买 高级版 · 按月').click()
    await account.getByRole('radio', { name: '支付宝' }).check()
    await button('下单并扫码支付').click()
    await expect(account.getByRole('img', { name: '支付宝付款码' })).toBeVisible()
    await control('pay')
    await expect(account.getByText('已发放', { exact: true })).toBeVisible()
    await button('完成').click()
    const available = account.locator('dt', { hasText: /^可用$/u }).locator('+ dd')
    await expect(available).toHaveText('100,000')
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const models = db.prepare(`SELECT json_extract(model.value, '$.kind') AS kind
        FROM cloud_cache, json_each(json_extract(payload, '$.items.models.content'), '$.models') AS model
        WHERE environment = ? AND cloud_cache.kind = 'catalog' ORDER BY 1`)
      await expect.poll(() => models.all(process.env.HUA_ACCOUNT_API_BASE_URL!).map(row => row.kind))
        .toEqual(['image', 'llm', 'video'])
    } finally {
      db.close()
    }
    await button('额度流水').click()
    const entries = account.getByRole('list', { name: '额度流水' }).getByRole('listitem')
    await expect(entries).toHaveCount(1)
    await expect(entries).toContainText('+100,000')
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('button', { name: '助手模型' }).click()
    await expect(settings.getByText(/高级版 · 可用 100,000 额度/u)).toBeVisible()
    for (const kind of ['llm', 'image', 'video']) {
      if (kind === 'image') {
        await settings.getByRole('button', { name: '生成服务' }).click()
        await settings.getByText('hua 云端', { exact: true }).click()
      }
      const source = settings.locator(`[data-capability="${kind}"]`).getByRole('button', { name: '云端 AI', exact: true })
      await source.click()
      await expect(source).toHaveAttribute('aria-pressed', 'true')
    }
    await page.keyboard.press('Escape')
    await newSession(page)
    await page.getByRole('button', { name: /选择模型/u }).click()
    await page.getByRole('menuitemradio', { name: /Local chat/u }).click()
    await sendCloudChat(page, '描写清晨的湖泊')
    await expect(page.locator('[data-conversation-content]').getByText(/word1 word2 .*word10/u)).toBeVisible()
    await checkBilling(page, 2)
    await openCanvas()
    await generate(page, 'image', imageModel, '湖边的木船')
    const image = { model: imageModel, source: 'cloud', currency: 'HUA_CREDIT', estimate: 7, status: 'succeeded', mime: 'image/png' }
    await expect.poll(() => tasks(home)).toMatchObject([image])
    await checkBilling(page, 3)
    await generate(page, 'video', videoModel, '镜头缓缓移向湖边的木船')
    const video = { model: videoModel, source: 'cloud', currency: 'HUA_CREDIT', estimate: 5, status: 'running', receipt: expect.any(String), mime: null }
    await expect.poll(() => tasks(home)).toMatchObject([image, video])
    const receipt = tasks(home)[1]!.receipt
    await setVideoVendor(page, false)
    const restored = await restart('product')
    await reopenCanvas()
    const canvasChat = restored.locator('main[data-mode] aside [data-conversation-session]')
    await expect(canvasChat).toHaveAttribute('data-conversation-session', /^canvas-/u)
    const canvasSession = await canvasChat.getAttribute('data-conversation-session')
    await expect(canvasChat.getByRole('button', { name: '选择模型，当前 Local chat', exact: true })).toBeVisible()
    const finish = await fetch(process.env.HUA_E2E_FAKES + '/media/finish', { method: 'POST' })
    expect(finish.ok).toBe(true)
    await expect(restored.locator('.react-flow__node-video_generation').getByTestId('node-run-bar')).toContainText('云端已受理任务')
    await expandSidebar(restored)
    const entry = restored.locator('[data-hua-tasks-entry="sidebar"]')
    await entry.getByRole('button', { name: '已暂停 1', exact: true }).click()
    const paused = restored.locator('[data-task-status=running]')
    await expect(paused).toContainText('重新启用模型插件后继续查询')
    await expect(paused).toContainText('已暂停')
    await expect(paused).toContainText('预估 5 额度')
    await expect(paused).not.toContainText('CNY')
    await expect(paused.getByRole('button', { name: '停止跟踪' })).toHaveCount(0)
    await restored.screenshot({ path: test.info().outputPath('cloud-vendor-paused.png') })
    await restored.getByRole('button', { name: '关闭任务列表' }).click()
    await setVideoVendor(restored, true)
    await expect.poll(() => tasks(home)).toMatchObject([image, { ...video, receipt, status: 'succeeded', mime: 'video/mp4' }])
    await entry.getByRole('button', { name: '生成任务', exact: true }).click()
    const completed = restored.locator('li[data-task-status=succeeded]')
    await expect(completed).toHaveText([/5 额度/u, /7 额度/u])
    await expect(completed.filter({ hasText: /预估|CNY/u })).toHaveCount(0)
    await restored.screenshot({ path: test.info().outputPath('cloud-task-credits.png') })
    await restored.getByRole('button', { name: '关闭任务列表' }).click()
    await checkBilling(restored, 4)
    const submissions = await fetch(process.env.HUA_E2E_FAKES + '/media/submitted')
    expect(await submissions.json()).toEqual({ image: 1, video: 1 })
    await addByok(restored)
    await expectCloudOnly(restored)
    await control('hold')
    await expectRefusal(restored, '再写一句湖边的景色', 'HUA_GW_INSUFFICIENT_CREDITS',
      '云端额度不足，请在「设置」的「账号」中查看额度流水或购买额度')
    await control('release')
    await control('gateway-offline')
    await expectRefusal(restored, '描写湖上的清风', 'HUA_ACCOUNT_UNAVAILABLE',
      '无法连接云端网关，请检查网络连接后重新发送消息')
    await checkBilling(restored, 4)
    const panel = await openSettings(restored)
    await panel.getByRole('button', { name: '账号', exact: true }).click()
    const profile = panel.getByRole('region', { name: 'hua 账号' })
    await control('offline')
    await profile.getByRole('button', { name: '刷新', exact: true }).click()
    await expect(profile.getByText(/无法刷新会员与额度|当前离线/u)).toBeVisible()
    await expect(profile.locator('dt', { hasText: /^可用$/u }).locator('+ dd')).toHaveText('99,908')
    await restored.keyboard.press('Escape')
    await reopenCanvas()
    await restored.getByRole('button', { name: '新建节点' }).click()
    await restored.getByRole('menuitem', { name: /^文本/u }).click()
    const nodes = restored.locator('.react-flow__node-text')
    await expect(nodes).toHaveCount(1)
    await control('online')
    await openSettings(restored)
    await panel.getByRole('button', { name: '助手模型' }).click()
    const own = panel.locator('[data-capability="llm"]').getByRole('button', { name: '我的连接' })
    await own.click()
    await expect(own).toHaveAttribute('aria-pressed', 'true')
    await panel.getByRole('button', { name: '账号', exact: true }).click()
    await profile.getByRole('button', { name: '退出登录' }).click()
    await expect(profile.getByText('登录后查看会员与额度')).toBeVisible()
    await restored.keyboard.press('Escape')
    await expect(nodes).toHaveCount(1)
    await expect(canvasChat).toHaveAttribute('data-conversation-session', canvasSession!)
    const byok = '选择模型，当前 Chat Latest'
    await expect(canvasChat.getByRole('button', { name: byok, exact: true })).toBeVisible()
    const reopened = await restart('product')
    await reopenCanvas()
    const saved = reopened.locator('.react-flow__node-text')
    await expect(saved).toHaveCount(1)
    const reopenedChat = reopened.locator('main[data-mode] aside [data-conversation-session]')
    await expect(reopenedChat).toHaveAttribute('data-conversation-session', canvasSession!)
    await expect(reopenedChat.getByRole('button', { name: byok, exact: true })).toBeVisible()
    await chat('在画布上添加文本节点：清晨的湖泊')
    await expect(reopened.getByText(/已在画布上添加文本节点/u)).toBeVisible()
    await expect(saved).toHaveCount(2)
    await expect(saved.filter({ hasText: '清晨的湖泊' })).toHaveCount(1)
  }, { models: 'product', mediaImport: true })
})
