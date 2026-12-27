/** Desktop product profile against a fresh Cloud API, gateway and worker. */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from '../fixtures.ts'
import { openAccount } from '../helpers/account.ts'

async function control(action: 'pay' | 'offline' | 'online') {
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

test('隔离云端购买会员、核对流水，离线创作并在退出登录后使用 BYOK', async () => {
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
    await control('offline')
    await button('刷新').click()
    await expect(account.getByText(/无法刷新会员与额度|当前离线/u)).toBeVisible()
    await expect(available).toHaveText('100,000')
    await page.keyboard.press('Escape')
    await openCanvas()
    await page.getByRole('button', { name: '新建节点' }).click()
    await page.getByRole('menuitem', { name: /^文本/u }).click()
    const nodes = page.locator('.react-flow__node-text')
    await expect(nodes).toHaveCount(1)
    await control('online')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('button', { name: '账号', exact: true }).click()
    await button('刷新').click()
    await expect(available).toHaveText('100,000')
    await settings.getByRole('button', { name: 'AI 服务' }).click()
    await expect(settings.getByText(/高级版 · 可用 100,000 额度/u)).toBeVisible()
    const sources = []
    for (const kind of ['llm', 'image', 'video']) {
      const source = settings.locator(`[data-capability="${kind}"]`).getByRole('button', { name: '云端 AI', exact: true })
      await expect(source).toBeVisible()
      sources.push({ kind, enabled: await source.isEnabled(), reason: await source.getAttribute('title') })
    }
    await test.info().attach('cloud-sources', { body: JSON.stringify(sources), contentType: 'application/json' })
    await settings.getByRole('button', { name: '账号', exact: true }).click()
    await button('退出登录').click()
    await expect(account.getByText('登录后查看会员与额度')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(nodes).toHaveCount(1)
    const reopened = await restart('replay')
    await reopenCanvas()
    const saved = reopened.locator('.react-flow__node-text')
    await expect(saved).toHaveCount(1)
    await chat('在画布上添加文本节点：清晨的湖泊')
    await expect(reopened.getByText(/已在画布上添加文本节点/u)).toBeVisible()
    await expect(saved).toHaveCount(2)
  }, { models: 'product' })
})
