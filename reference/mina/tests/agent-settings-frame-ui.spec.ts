import { modelPreferences } from './model-preferences.fixture'
import { test, expect, type Page } from '@playwright/test'

const now = '2026-09-16T01:00:00.000Z'
const user = { id: 'u', username: 'mina', displayName: 'Mina', email: 'a@example.test', createdAt: now, updatedAt: now, role: 'user' }

/**
 * A model's own grid, as the catalogue publishes it. The page must render
 * whatever it is sent — the real Seedream/Seedance tables are checked in
 * `packages/contracts/tests/frame-options.test.ts`, not here.
 */
const foldedFrame = {
  ratios: [{ label: '1:1', value: '1:1' }, { label: '4:3', value: '4:3' }, { label: '16:9', value: '16:9' }],
  resolutionKey: 'size',
  resolutions: [{ label: '1K', value: '1K' }, { label: '2K', value: '2K' }],
  sizes: {
    '1K': { '1:1': '1024x1024', '4:3': '1152x864', '16:9': '1424x800' },
    '2K': { '1:1': '2048x2048', '4:3': '2368x1776', '16:9': '2816x1584' },
  },
}
const splitFrame = {
  ratioKey: 'ratio',
  ratios: [{ label: '16:9', value: '16:9' }, { label: 'adaptive', value: 'adaptive' }],
  resolutionKey: 'resolution',
  resolutions: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }],
}

const catalog = {
  items: [
    {
      available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2K' },
      displayName: 'Folded image model', fields: [], frame: foldedFrame,
      kind: 'image_generation', model: 'folded-image', provider: 'test',
    },
    {
      available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2K', count: 1 },
      displayName: 'Seedream 5.5', fields: [{ key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K' }],
      frame: {
        ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'].map((value) => ({ label: value, value })),
        resolutionKey: 'size',
        resolutions: ['1K', '1.5K', '2K'].map((value) => ({ label: value, value })),
        sizes: {
          '1K': { '1:1': '1024x1024' },
          '1.5K': { '3:2': '1872x1248' },
          '2K': { '1:1': '2048x2048' },
        },
      },
      kind: 'image_generation', model: 'doubao-seedream-5-5-261028', provider: 'volcengine',
    },
    {
      available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p' },
      displayName: 'Split video model', fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 15, step: 1 }], frame: splitFrame,
      kind: 'video_generation', model: 'split-video', provider: 'test',
    },
  ],
}

const profile = {
  item: {
    imageDefaults: { providerName: 'test', model: 'folded-image', size: '2368x1776', params: { size: '2368x1776' } },
    videoDefaults: { providerName: 'test', model: 'split-video', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: false, params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' } },
  },
}

async function setup(page: Page) {
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((auth) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences() }))
  await page.route('**/api/tasks/models*', route => route.fulfill({ json: catalog }))
  await page.route('**/api/agent/generation-profile*', route => route.fulfill({ json: profile }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('unavailable media model names stay within their fields on desktop and mobile', async ({ page }) => {
  await setup(page)
  const imageModel = 'doubao-seedream-5-0-pro-260628-' + 'unbroken'.repeat(20)
  const videoModel = 'doubao-seedance-2-0-260128-' + 'unbroken'.repeat(20)
  await page.route('**/api/agent/generation-profile*', route => route.fulfill({ json: { item: {
    ...profile.item,
    imageDefaults: { ...profile.item.imageDefaults, providerName: 'volcengine', model: imageModel },
    videoDefaults: { ...profile.item.videoDefaults, providerName: 'volcengine', model: videoModel },
  } } }))
  await page.route('**/api/tasks/models*', route => route.fulfill({ json: { items: [] } }))
  await page.goto('/account/agent')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    for (const [label, name] of [['图片模型', imageModel], ['视频模型', videoModel]]) {
      const picker = page.getByRole('combobox', { name: label, exact: true })
      await expect(picker).toBeVisible()
      await expect(picker).toBeDisabled()
      const bounds = await picker.evaluate(element => {
        const field = element.closest('[role="combobox"]')!.parentElement!.parentElement!
        const row = field.parentElement!
        const text = element.querySelector('span')!
        const rect = element.getBoundingClientRect(), limit = row.getBoundingClientRect()
        return { right: rect.right, limit: limit.right, width: rect.width, scroll: text.scrollWidth, visible: text.clientWidth,
          height: getComputedStyle(element).height, radius: getComputedStyle(element).borderRadius }
      })
      expect(bounds.right).toBeLessThanOrEqual(bounds.limit + 1)
      expect(bounds.scroll).toBeGreaterThan(bounds.visible)
      expect(bounds.height).toBe('32px')
      expect(bounds.radius).toBe('6px')
      const note = page.getByText(`当前模型 ${name} 暂不可用，请重新选择；原配置已保留。`, { exact: true })
      await expect(note).toBeVisible()
      expect(await note.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: `temp/settings-ui/unavailable-model-${width}.png`, fullPage: true })
  }
})

test('assistant defaults pick a frame from the grid the catalogue publishes', async ({ page }) => {
  await setup(page)
  let saved: { imageDefaults?: Record<string, unknown>; videoDefaults?: Record<string, unknown> } | undefined
  await page.route('**/api/agent/generation-profile', async route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: profile })
    saved = route.request().postDataJSON()
    return route.fulfill({ json: { item: { ...profile.item, ...saved } } })
  })
  await page.goto('/account/agent')

  const model = page.getByRole('combobox', { name: '视频模型', exact: true })
  await expect(model).toBeVisible()
  await page.screenshot({ path: 'temp/settings-ui/agent-settings.png', fullPage: true })
  await expect(model).toHaveAttribute('aria-expanded', 'false')
  await model.press('Space')
  await expect(page.getByRole('option', { name: /Split video model/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '13 秒', exact: true }).click()
  await expect.poll(() => saved?.videoDefaults).toMatchObject({ defaultDurationSeconds: 13, params: { durationSeconds: 13 } })
  await page.getByRole('button', { name: '自定义', exact: true }).click()
  const duration = page.getByRole('spinbutton', { name: '默认时长（秒）' })
  await duration.fill('11')
  await duration.press('Tab')
  await expect.poll(() => saved?.videoDefaults).toMatchObject({ defaultDurationSeconds: 11, params: { durationSeconds: 11 } })

  // A folded model stores one size; the trigger says which cell that is.
  const image = page.getByRole('button', { name: '图片分辨率' })
  await expect(image).toContainText('4:3 · 2K')
  await image.click()
  const imageGrid = page.getByRole('dialog')
  await expect(imageGrid.getByRole('button', { name: '1K', exact: true })).toBeVisible()
  await imageGrid.getByRole('button', { name: '16:9', exact: true }).click()
  await expect(image).toContainText('16:9 · 2K')
  await page.keyboard.press('Escape')

  // A split model keeps an axis per parameter, and `adaptive` reads as 自动.
  const video = page.getByRole('button', { name: '视频分辨率' })
  await expect(video).toContainText('16:9 · 720p')
  await video.click()
  const videoGrid = page.getByRole('dialog')
  await videoGrid.getByRole('button', { name: '1080p', exact: true }).click()
  await expect(video).toContainText('16:9 · 1080p')
  // The grid stays open across both axes, so the ratio is one more click.
  await videoGrid.getByRole('button', { name: '自动', exact: true }).click()
  await expect(video).toContainText('自动 · 1080p')
  await page.keyboard.press('Escape')

  // Both axes reach the saved profile: the params the model reads, and the
  // mirrors the planning chains read.
  await expect.poll(() => saved?.imageDefaults).toMatchObject({
    params: { size: '2816x1584' },
    size: '2816x1584',
  })
  expect(saved?.videoDefaults).toMatchObject({
    aspectRatio: 'adaptive',
    params: { ratio: 'adaptive', resolution: '1080p' },
    resolution: '1080p',
  })
})

test('Seedream 5.5 model preferences save the selected preset dimensions', async ({ page }) => {
  await setup(page)
  let saved: { imageDefaults?: Record<string, unknown> } | undefined
  await page.route('**/api/agent/generation-profile', async route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: profile })
    saved = route.request().postDataJSON()
    return route.fulfill({ json: { item: { ...profile.item, ...saved } } })
  })
  await page.goto('/account/agent')

  const model = page.getByRole('combobox', { name: '图片模型', exact: true })
  await model.click()
  await page.getByRole('option', { name: /Seedream 5\.5/ }).click()
  const frame = page.getByRole('button', { name: '图片分辨率' })
  await expect(frame).toContainText('2K')
  await frame.click()
  const grid = page.getByRole('dialog')
  await grid.getByRole('button', { name: '1.5K', exact: true }).click()
  await grid.getByRole('button', { name: '3:2', exact: true }).click()
  await expect.poll(() => saved?.imageDefaults).toMatchObject({
    providerName: 'volcengine',
    model: 'doubao-seedream-5-5-261028',
    size: '1872x1248',
    params: { size: '1872x1248' },
  })
})
