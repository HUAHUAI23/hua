import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { expect, it } from 'bun:test'
import { chromium } from 'playwright'
import { uuidv7 } from '@hua/ids'
import { AuthError } from '../src/auth/errors.ts'
import { startBrowserLogin } from './auth-contract.ts'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'

it.skipIf(!existsSync(chromium.executablePath()))('keeps one slow SMS navigation across repeated clicks and Enter after a failed send', async () => {
  const delivery = Promise.withResolvers<void>()
  const { app } = createAuthApp(new RouteRepository(), new Date(), {
    async send({ captcha }) {
      if (captcha !== 'test') throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Invalid captcha')
      await delivery.promise
      return { challenge_id: uuidv7(), expires_at: new Date(Date.now() + 300_000).toISOString() }
    },
    async verify() { throw new Error('Unexpected verification') },
  })
  const { user_code } = await startBrowserLogin(app)
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    const origin = 'https://cloud.example.test'
    const path = origin + '/auth/sms/code'
    let posts = 0
    await page.route(origin + '/**', async route => {
      const request = route.request()
      if (request.url() === path && request.method() === 'POST') posts++
      const response = await app.request(request.url(), {
        method: request.method(), headers: request.headers(), body: request.postData(),
      })
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
    })
    await page.goto(origin + '/auth/authorize?user_code=' + user_code)
    const send = page.getByRole('button', { name: 'Send SMS code' })
    const phone = page.locator('[name=phone]')
    const captcha = page.locator('[name=captcha]')
    await send.click()
    expect(await send.isEnabled()).toBe(true)
    await phone.fill('+12025550123')
    await captcha.fill('wrong')
    await send.click()
    await page.getByRole('alert').waitFor()
    expect(posts).toBe(1)
    posts = 0
    await phone.fill('+12025550123')
    await captcha.fill('test')
    const box = await send.boundingBox()
    const input = await captcha.boundingBox()
    assert(box && input)
    const click = () => page.mouse.click(box.x + 10, box.y + 10)
    const pending = page.waitForRequest(path)
    await click()
    await pending
    await click()
    await page.mouse.click(input.x + 10, input.y + 10)
    await page.keyboard.press('Enter')
    delivery.resolve()
    const code = page.locator('[name=code]')
    await code.fill('123456')
    expect(await code.inputValue()).toBe('123456')
    expect(posts).toBe(1)
  } finally {
    delivery.resolve()
    await browser.close()
  }
}, 15000)
